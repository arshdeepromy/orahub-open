// OraHub Connect. Usage (config file default /etc/orahub/connect.json, change with --config=...):
//   orahub-connect                                   start the server
//   orahub-connect init --helpdesk-url=http://... --master-key-file=/etc/orahub/master.key
//   orahub-connect helpdesk --user-id=8 < token      store the help desk token; prints the webhook secret once
//   orahub-connect product add --code=FLW --name=OraFlows --group=OraFlows   prints the product key once
//   orahub-connect product webhook --code=FLW --url=https://...   where events for the product go
//   orahub-connect product rotate --code=FLW         new product key and webhook secret (printed once)
//   orahub-connect product enable|disable --code=FLW
//   orahub-connect product incidents --code=SEC --allow=true   may this key raise incidents (default false)
//   orahub-connect list                              products, never secrets
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { serve } from "@hono/node-server";
import { loadMasterKeyFile, open, seal } from "@orahub/crypto";
import { applyTlsPolicy, createSafeFetch } from "@orahub/http";
import {
  type Config,
  DEFAULT_CONFIG_PATH,
  isPrivateHttpUrl,
  loadConfig,
  type ProductConfig,
  saveConfig,
} from "./config.js";
import { createPrivateFetch } from "./private-fetch.js";
import { createApp } from "./server.js";
import { createHelpdesk } from "./zammad.js";

applyTlsPolicy();

const args = process.argv.slice(2).filter((a) => !a.startsWith("--"));
function flag(name: string): string | undefined {
  const arg = process.argv.find((a) => a.startsWith(`--${name}=`));
  return arg?.slice(name.length + 3);
}
function need(name: string): string {
  const value = flag(name);
  if (!value) fail(`Give --${name}=...`);
  return value as string;
}
function fail(message: string): never {
  console.error(message);
  process.exit(2);
}

const configPath = flag("config") ?? DEFAULT_CONFIG_PATH;
const secret = (prefix: string) => `${prefix}${randomBytes(32).toString("base64url")}`;

function newProductKeys(code: string, key: Buffer) {
  const keyId = `${code.toLowerCase()}_${randomBytes(9).toString("base64url")}`;
  const productSecret = secret("ohp_");
  const webhookSecret = secret("ohw_");
  return {
    stored: { keyId, secret: seal(productSecret, key), webhookSecret: seal(webhookSecret, key) },
    shown: { keyId, productSecret, webhookSecret },
  };
}

function printOnce(lines: Record<string, string>) {
  console.log("Copy these now. They are not shown again.");
  for (const [name, value] of Object.entries(lines)) console.log(`  ${name}: ${value}`);
}

function product(config: Config): ProductConfig {
  const code = need("code").toUpperCase();
  const found = config.products.find((p) => p.code === code);
  if (!found) fail(`No product ${code}.`);
  return found;
}

function start() {
  const config = loadConfig(configPath);
  const key = loadMasterKeyFile(config.masterKeyFile);
  if (!config.helpdesk.token || !config.helpdesk.webhookSecret) fail("Run `orahub-connect helpdesk` first.");
  const app = createApp({
    helpdesk: createHelpdesk(config.helpdesk.url, open(config.helpdesk.token, key)),
    products: config.products.map((p) => ({
      ...p,
      secret: open(p.secret, key),
      webhookSecret: open(p.webhookSecret, key),
    })),
    helpdeskWebhookSecret: open(config.helpdesk.webhookSecret, key),
    integrationUserId: config.helpdesk.userId,
    safeFetch: createSafeFetch(),
    privateFetch: createPrivateFetch(),
    now: () => new Date(),
  });
  serve({ fetch: app.fetch, hostname: config.listen.host, port: config.listen.port });
  console.log(
    `OraHub Connect on ${config.listen.host}:${config.listen.port}, ${config.products.length} products`,
  );
}

const [command, sub] = args;
switch (command) {
  case undefined:
    start();
    break;
  case "init": {
    if (existsSync(configPath)) fail(`${configPath} already exists. Nothing changed.`);
    const masterKeyFile = need("master-key-file");
    loadMasterKeyFile(masterKeyFile);
    saveConfig(
      {
        masterKeyFile,
        listen: { host: "0.0.0.0", port: 8490 },
        helpdesk: { url: need("helpdesk-url"), token: "", webhookSecret: "", userId: 0 },
        products: [],
      },
      configPath,
    );
    console.log(`Wrote ${configPath}.`);
    break;
  }
  case "helpdesk": {
    const config = loadConfig(configPath);
    const key = loadMasterKeyFile(config.masterKeyFile);
    const token = readFileSync(0, "utf8").trim();
    if (token.length < 20) fail("Give the help desk token on standard input.");
    const webhookSecret = secret("");
    config.helpdesk = {
      ...config.helpdesk,
      token: seal(token, key),
      webhookSecret: seal(webhookSecret, key),
      userId: Number(need("user-id")),
    };
    saveConfig(config, configPath);
    printOnce({ "Help desk webhook secret": webhookSecret });
    break;
  }
  case "product": {
    const config = loadConfig(configPath);
    const key = loadMasterKeyFile(config.masterKeyFile);
    if (sub === "add") {
      const code = need("code").toUpperCase();
      if (config.products.some((p) => p.code === code)) fail(`${code} already exists. Use rotate.`);
      const keys = newProductKeys(code, key);
      config.products.push({
        code,
        name: need("name"),
        group: need("group"),
        enabled: true,
        incidents: flag("incidents") === "true",
        webhookUrl: flag("webhook-url") ?? "",
        ...keys.stored,
      });
      saveConfig(config, configPath);
      printOnce({
        "Product key id": keys.shown.keyId,
        "Product secret": keys.shown.productSecret,
        "Webhook secret": keys.shown.webhookSecret,
      });
    } else if (sub === "rotate") {
      const p = product(config);
      const keys = newProductKeys(p.code, key);
      Object.assign(p, keys.stored);
      saveConfig(config, configPath);
      printOnce({
        "Product key id": keys.shown.keyId,
        "Product secret": keys.shown.productSecret,
        "Webhook secret": keys.shown.webhookSecret,
      });
    } else if (sub === "webhook") {
      const url = need("url");
      if (!url.startsWith("https://") && !isPrivateHttpUrl(url))
        fail(
          "The address must start with https://, or be http:// to a private IPv4 address (10.x, 172.16-31.x, 192.168.x).",
        );
      product(config).webhookUrl = url;
      saveConfig(config, configPath);
      console.log("Saved. Restart OraHub Connect to use it.");
    } else if (sub === "enable" || sub === "disable") {
      product(config).enabled = sub === "enable";
      saveConfig(config, configPath);
      console.log("Saved. Restart OraHub Connect to use it.");
    } else if (sub === "incidents") {
      const allow = need("allow");
      if (allow !== "true" && allow !== "false") fail("Give --allow=true or --allow=false");
      product(config).incidents = allow === "true";
      saveConfig(config, configPath);
      console.log("Saved. Restart OraHub Connect to use it.");
    } else fail("product add|rotate|webhook|enable|disable|incidents");
    break;
  }
  case "list": {
    const config = loadConfig(configPath);
    for (const p of config.products)
      console.log(
        `${p.code}  ${p.name}  group=${p.group}  ${p.enabled ? "on" : "off"}${p.incidents ? "  incidents" : ""}  key=${p.keyId}  webhook=${p.webhookUrl || "(none)"}`,
      );
    break;
  }
  default:
    fail("Unknown command. See the top of main.ts.");
}
