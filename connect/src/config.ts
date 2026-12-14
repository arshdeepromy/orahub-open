// The connect file: the only settings OraHub Connect reads. Written by `orahub-connect` commands, never
// by hand-editing secrets. Secrets in it are sealed with the master key (AES-256-GCM). No environment
// variables are read anywhere.
import { chmodSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { isIP } from "node:net";
import { blockedReason } from "@orahub/http";
import * as z from "zod";

export const DEFAULT_CONFIG_PATH = "/etc/orahub/connect.json";

export const CATEGORIES = [
  "question",
  "technical_support",
  "bug",
  "feature_request",
  "payment_issue",
] as const;
export type Category = (typeof CATEGORIES)[number];

const ProductSchema = z.object({
  /** Short code, e.g. FLW. Also the start of the product key id. */
  code: z.string().regex(/^[A-Z]{3}$/),
  /** Shown to staff, e.g. OraFlows. */
  name: z.string().min(1).max(40),
  /** The help desk group that holds this product's tickets. The product can reach no other group. */
  group: z.string().min(1).max(80),
  enabled: z.boolean().default(true),
  /** May raise incidents (POST /v1/incidents): a monitoring tool, not a customer-facing product. */
  incidents: z.boolean().default(false),
  /** Public part of the product key, sent in X-OraHub-Product. */
  keyId: z.string().min(8).max(40),
  /** Sealed HMAC secret the product signs requests with. */
  secret: z.string().min(1),
  /**
   * Where events for this product go. Empty until the product is set up. https, or plain http only
   * to a private IPv4 address written as numbers (a product reached over the private network/VPN).
   */
  webhookUrl: z
    .string()
    .url()
    .refine((u) => u.startsWith("https://") || isPrivateHttpUrl(u), "https, or http to a private address")
    .or(z.literal(""))
    .default(""),
  /** Sealed HMAC secret for events sent to the product. */
  webhookSecret: z.string().min(1),
});
export type ProductConfig = z.infer<typeof ProductSchema>;

/** http://<private IPv4>[:port]/path: only private-network addresses, never a name (no DNS). */
export function isPrivateHttpUrl(value: string): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.protocol !== "http:" || url.username || url.password) return false;
  if (isIP(url.hostname) !== 4) return false;
  return blockedReason(url.hostname) === "private";
}

export const ConfigSchema = z.object({
  masterKeyFile: z.string().startsWith("/"),
  listen: z
    .object({ host: z.string().default("0.0.0.0"), port: z.number().int().min(1).max(65535).default(8490) })
    .default({ host: "0.0.0.0", port: 8490 }),
  helpdesk: z.object({
    /** Internal address of the help desk API, e.g. http://zammad-nginx:8080 (same private network). */
    url: z.string().url(),
    /** Sealed API token of the integration user. */
    token: z.string().default(""),
    /** Sealed secret the help desk signs its webhooks with. */
    webhookSecret: z.string().default(""),
    /** The integration user's id: its own articles are never sent back to products. */
    userId: z.number().int().default(0),
  }),
  products: z.array(ProductSchema).default([]),
});
export type Config = z.infer<typeof ConfigSchema>;

export function parseConfig(json: unknown, path = "config"): Config {
  const parsed = ConfigSchema.safeParse(json);
  if (!parsed.success)
    throw new Error(
      `${path} is not valid: ${parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`,
    );
  const codes = new Set<string>();
  const groups = new Set<string>();
  for (const p of parsed.data.products) {
    if (codes.has(p.code)) throw new Error(`${path}: product ${p.code} is listed twice.`);
    if (groups.has(p.group)) throw new Error(`${path}: group ${p.group} belongs to two products.`);
    codes.add(p.code);
    groups.add(p.group);
  }
  return parsed.data;
}

export function loadConfig(path: string = DEFAULT_CONFIG_PATH): Config {
  let json: unknown;
  try {
    json = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    throw new Error(`Could not read ${path}: ${(error as Error).message}`);
  }
  return parseConfig(json, path);
}

/** Writes atomically with owner-only permissions. */
export function saveConfig(config: Config, path: string = DEFAULT_CONFIG_PATH): void {
  parseConfig(config, path);
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
  chmodSync(tmp, 0o600);
  renameSync(tmp, path);
}
