// OraHub MCP gateway.
// Lets an MCP client (OraBots) connect to OraHub with only the URL: the client finds
// the sign-in through standard OAuth discovery, the person signs in with OraFlows SSO,
// and the gateway checks the SSO token before passing the call to OraHub's own MCP
// server with the OraBots service account's token. The OraHub token never leaves
// this server.
//
//   GET  /.well-known/oauth-protected-resource[/mcp]      resource metadata (RFC 9728)
//   GET  /.well-known/oauth-authorization-server/mcp-auth  sign-in metadata (RFC 8414)
//   POST /mcp-auth/register                                hands out the one SSO client (RFC 7591 shape)
//   POST /mcp                                              checked, then sent to OraHub
import http from "node:http";
import crypto from "node:crypto";
import fs from "node:fs";

const cfg = JSON.parse(fs.readFileSync(process.env.MCP_GATEWAY_CONFIG || "/run/mcp/config.json", "utf8"));
// cfg = { public_base, sso_issuer, client_id, allowed_redirect_uris: [], required_group,
//         zammad_upstream: {host, port}, zammad_token }
const PORT = Number(process.env.PORT || 8080);
const BASE = cfg.public_base.replace(/\/$/, ""); // e.g. https://hub.example.com
const PUBLIC_HOST = new URL(BASE).host;
const AUTH_ISSUER = `${BASE}/mcp-auth`;
const RESOURCE = `${BASE}/mcp`;
const RESOURCE_METADATA = `${BASE}/.well-known/oauth-protected-resource/mcp`;
const SSO = cfg.sso_issuer.replace(/\/$/, ""); // e.g. https://sso.example.com/application/o/orahub-mcp
const SSO_ORIGIN = new URL(SSO).origin;
const MAX_BODY = 8 * 1024 * 1024;
const PASS_REQUEST_HEADERS = ["content-type", "accept", "mcp-session-id", "mcp-protocol-version", "last-event-id"];
const PASS_RESPONSE_HEADERS = ["content-type", "mcp-session-id", "cache-control"];

function send(res, status, obj, headers = {}) {
  const data = JSON.stringify(obj);
  res.writeHead(status, {
    "content-type": "application/json",
    "content-length": Buffer.byteLength(data),
    "cache-control": "no-store",
    ...headers,
  });
  res.end(data);
}

// ---- SSO token check (RS256 / ES256 JWT from the SSO provider) ----
let jwks = { keys: [], fetched: 0 };
async function signingKey(kid) {
  const fresh = Date.now() - jwks.fetched < 10 * 60 * 1000;
  let key = jwks.keys.find((k) => k.kid === kid);
  if (!key && !fresh) {
    const res = await fetch(`${SSO}/jwks/`, { signal: AbortSignal.timeout(10000) });
    if (!res.ok) throw new Error(`jwks HTTP ${res.status}`);
    jwks = { keys: (await res.json()).keys || [], fetched: Date.now() };
    key = jwks.keys.find((k) => k.kid === kid);
  }
  return key ? crypto.createPublicKey({ key, format: "jwk" }) : null;
}

async function verifySsoToken(token) {
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  let header;
  let claims;
  try {
    header = JSON.parse(Buffer.from(parts[0], "base64url"));
    claims = JSON.parse(Buffer.from(parts[1], "base64url"));
  } catch {
    return null;
  }
  const algs = { RS256: "RSA-SHA256", ES256: "SHA256" };
  if (!algs[header.alg] || !header.kid) return null;
  const key = await signingKey(header.kid);
  if (!key) return null;
  const ok = crypto.verify(
    algs[header.alg],
    Buffer.from(`${parts[0]}.${parts[1]}`),
    header.alg === "ES256" ? { key, dsaEncoding: "ieee-p1363" } : key,
    Buffer.from(parts[2], "base64url"),
  );
  if (!ok) return null;
  const now = Math.floor(Date.now() / 1000);
  const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (claims.iss !== `${SSO}/` && claims.iss !== SSO) return null;
  if (!aud.includes(cfg.client_id)) return null;
  if (typeof claims.exp !== "number" || claims.exp < now - 30) return null;
  if (cfg.required_group && !(Array.isArray(claims.groups) && claims.groups.includes(cfg.required_group))) return null;
  return claims;
}

// ---- OAuth discovery ----
function resourceMetadata() {
  return {
    resource: RESOURCE,
    authorization_servers: [AUTH_ISSUER],
    bearer_methods_supported: ["header"],
    scopes_supported: ["openid", "email", "profile", "offline_access"],
    resource_name: "OraHub",
  };
}

function authServerMetadata() {
  return {
    issuer: AUTH_ISSUER,
    authorization_endpoint: `${SSO_ORIGIN}/application/o/authorize/`,
    token_endpoint: `${SSO_ORIGIN}/application/o/token/`,
    registration_endpoint: `${AUTH_ISSUER}/register`,
    jwks_uri: `${SSO}/jwks/`,
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none"],
    scopes_supported: ["openid", "email", "profile", "offline_access"],
  };
}

async function readBody(req) {
  let size = 0;
  const chunks = [];
  for await (const c of req) {
    size += c.length;
    if (size > MAX_BODY) throw Object.assign(new Error("too large"), { status: 413 });
    chunks.push(c);
  }
  return Buffer.concat(chunks);
}

async function register(req, res) {
  let body;
  try {
    body = JSON.parse((await readBody(req)).toString("utf8") || "{}");
  } catch {
    return send(res, 400, { error: "invalid_client_metadata" });
  }
  const uris = Array.isArray(body.redirect_uris) ? body.redirect_uris : [];
  if (!uris.length || !uris.every((u) => cfg.allowed_redirect_uris.includes(u))) {
    return send(res, 400, { error: "invalid_redirect_uri", error_description: "This app is not allowed to connect to OraHub." });
  }
  send(res, 201, {
    client_id: cfg.client_id,
    client_id_issued_at: Math.floor(Date.now() / 1000),
    client_name: body.client_name || "MCP client",
    redirect_uris: uris,
    token_endpoint_auth_method: "none",
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
  });
}

// ---- MCP pass-through ----
function unauthorised(res) {
  send(
    res,
    401,
    { jsonrpc: "2.0", error: { code: -32001, message: "Sign in to OraHub is required." }, id: null },
    { "www-authenticate": `Bearer resource_metadata="${RESOURCE_METADATA}"` },
  );
}

async function mcp(req, res) {
  const auth = req.headers.authorization || "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
  const claims = token ? await verifySsoToken(token) : null;
  if (!claims) return unauthorised(res);

  const body = req.method === "POST" ? await readBody(req) : Buffer.alloc(0);
  const headers = { host: PUBLIC_HOST, authorization: `Bearer ${cfg.zammad_token}`, "content-length": body.length };
  for (const h of PASS_REQUEST_HEADERS) if (req.headers[h]) headers[h] = req.headers[h];
  // Who signed in, for OraHub's logs; OraHub itself sees the OraBots service account.
  headers["x-forwarded-user"] = String(claims.email || claims.sub || "").slice(0, 200);

  const up = http.request(
    { host: cfg.zammad_upstream.host, port: cfg.zammad_upstream.port, path: "/mcp", method: req.method, headers },
    (upRes) => {
      const out = {};
      for (const h of PASS_RESPONSE_HEADERS) if (upRes.headers[h]) out[h] = upRes.headers[h];
      // OraHub's own token challenge would point clients at the wrong sign-in.
      if (upRes.statusCode === 401) {
        upRes.resume();
        console.error("OraHub refused the service token");
        return send(res, 502, { jsonrpc: "2.0", error: { code: -32603, message: "OraHub connection is not set up." }, id: null });
      }
      // The answer to "initialize" names the server: show it as OraHub.
      if (String(upRes.headers["content-type"] || "").startsWith("application/json")) {
        const chunks = [];
        upRes.on("data", (c) => chunks.push(c));
        upRes.on("end", () => {
          let text = Buffer.concat(chunks).toString("utf8");
          try {
            const msg = JSON.parse(text);
            if (msg && msg.result && msg.result.serverInfo) {
              msg.result.serverInfo = { ...msg.result.serverInfo, name: "orahub", title: "OraHub" };
              text = JSON.stringify(msg);
            }
          } catch {}
          out["content-length"] = Buffer.byteLength(text);
          res.writeHead(upRes.statusCode || 502, out);
          res.end(text);
        });
        return;
      }
      res.writeHead(upRes.statusCode || 502, out);
      upRes.pipe(res);
    },
  );
  up.setTimeout(300000, () => up.destroy(new Error("upstream timeout")));
  up.on("error", (e) => {
    console.error(`upstream error: ${e.message}`);
    if (!res.headersSent) send(res, 502, { jsonrpc: "2.0", error: { code: -32603, message: "OraHub is not reachable." }, id: null });
    else res.end();
  });
  up.end(body);
}

http
  .createServer(async (req, res) => {
    try {
      const path = new URL(req.url, "http://x").pathname.replace(/\/+$/, "") || "/";
      if (req.method === "GET" && path === "/healthz") return send(res, 200, { ok: true });
      if (req.method === "GET" && (path === "/.well-known/oauth-protected-resource" || path === "/.well-known/oauth-protected-resource/mcp"))
        return send(res, 200, resourceMetadata());
      if (
        req.method === "GET" &&
        [
          "/.well-known/oauth-authorization-server/mcp-auth",
          "/.well-known/openid-configuration/mcp-auth",
          "/mcp-auth/.well-known/oauth-authorization-server",
          "/mcp-auth/.well-known/openid-configuration",
        ].includes(path)
      )
        return send(res, 200, authServerMetadata());
      if (req.method === "POST" && path === "/mcp-auth/register") return await register(req, res);
      if (path === "/mcp" && ["POST", "GET", "DELETE"].includes(req.method)) return await mcp(req, res);
      send(res, 404, { error: "not_found" });
    } catch (e) {
      console.error(`request failed: ${e.message}`);
      if (!res.headersSent) send(res, e.status || 500, { error: "server_error" });
    }
  })
  .listen(PORT, () => console.log(`orahub mcp gateway on :${PORT}`));
