// Ora Assistant gateway for OraHub.
// Gives OraHub an OpenAI-compatible endpoint (/v1/chat/completions, /v1/models)
// and sends the calls to Google Vertex AI (Gemini) with a service account, the
// same provider OraFlows' Ora Assistant uses. If Vertex fails, it falls back to
// the backup provider (Anthropic's OpenAI-compatible endpoint) when one is set.
// No packages: Node's own crypto signs the Google token request.
import http from "node:http";
import crypto from "node:crypto";
import fs from "node:fs";

const CONFIG_PATH = process.env.ORA_CONFIG || "/run/ora/config.json";
const PORT = Number(process.env.PORT || 8080);
const GOOGLE_TOKEN_URI = "https://oauth2.googleapis.com/token"; // hard-coded, never from the key file
const MAX_BODY = 4 * 1024 * 1024;

const cfg = JSON.parse(fs.readFileSync(CONFIG_PATH, "utf8"));
// cfg = { gateway_token, primary: {project_id, region, model, service_account:{client_email, private_key}},
//         backup: {model, api_key, enabled} }
const primary = cfg.primary;
const backup = cfg.backup && cfg.backup.enabled && cfg.backup.api_key ? cfg.backup : null;
const MODEL_ID = "ora-assistant";

let cachedToken = null; // { token, exp }

function b64url(buf) {
  return Buffer.from(buf).toString("base64url");
}

async function googleToken() {
  const now = Math.floor(Date.now() / 1000);
  if (cachedToken && cachedToken.exp - 120 > now) return cachedToken.token;
  const sa = primary.service_account;
  const header = b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claims = b64url(
    JSON.stringify({
      iss: sa.client_email,
      scope: "https://www.googleapis.com/auth/cloud-platform",
      aud: GOOGLE_TOKEN_URI,
      iat: now,
      exp: now + 3600,
    }),
  );
  const sig = crypto.createSign("RSA-SHA256").update(`${header}.${claims}`).sign(sa.private_key);
  const assertion = `${header}.${claims}.${b64url(sig)}`;
  const res = await fetch(GOOGLE_TOKEN_URI, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion }),
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw new Error(`token exchange failed: HTTP ${res.status}`);
  const body = await res.json();
  cachedToken = { token: body.access_token, exp: now + Number(body.expires_in || 3600) };
  return cachedToken.token;
}

function vertexUrl() {
  const region = primary.region || "global";
  const host = region === "global" ? "aiplatform.googleapis.com" : `${region}-aiplatform.googleapis.com`;
  return `https://${host}/v1/projects/${primary.project_id}/locations/${region}/endpoints/openapi/chat/completions`;
}

// Keep only fields every OpenAI-compatible backend accepts.
function cleanBody(body, model) {
  const out = { model, messages: body.messages, stream: false };
  if (typeof body.temperature === "number") out.temperature = body.temperature;
  if (typeof body.max_tokens === "number") out.max_tokens = body.max_tokens;
  if (body.response_format && body.response_format.type === "json_object") out.response_format = { type: "json_object" };
  return out;
}

async function callVertex(body) {
  const token = await googleToken();
  return fetch(vertexUrl(), {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify(cleanBody(body, `google/${primary.model}`)),
    signal: AbortSignal.timeout(120000),
  });
}

async function callBackup(body) {
  return fetch("https://api.anthropic.com/v1/chat/completions", {
    method: "POST",
    headers: { authorization: `Bearer ${backup.api_key}`, "content-type": "application/json" },
    body: JSON.stringify(cleanBody(body, backup.model)),
    signal: AbortSignal.timeout(120000),
  });
}

function send(res, status, obj) {
  const data = JSON.stringify(obj);
  res.writeHead(status, { "content-type": "application/json", "content-length": Buffer.byteLength(data) });
  res.end(data);
}

function authorised(req) {
  const want = Buffer.from(`Bearer ${cfg.gateway_token}`);
  const got = Buffer.from(req.headers.authorization || "");
  return got.length === want.length && crypto.timingSafeEqual(got, want);
}

async function readJson(req) {
  let size = 0;
  const chunks = [];
  for await (const c of req) {
    size += c.length;
    if (size > MAX_BODY) throw Object.assign(new Error("too large"), { status: 413 });
    chunks.push(c);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

async function chat(req, res) {
  const body = await readJson(req);
  if (!Array.isArray(body.messages)) return send(res, 400, { error: { message: "messages is required" } });
  let upstream;
  let used = "primary";
  try {
    upstream = await callVertex(body);
    if (!upstream.ok && backup && upstream.status >= 429) {
      console.error(`primary failed: HTTP ${upstream.status}, using backup`);
      upstream = await callBackup(body);
      used = "backup";
    }
  } catch (e) {
    if (!backup) throw e;
    console.error(`primary error: ${e.message}, using backup`);
    upstream = await callBackup(body);
    used = "backup";
  }
  const text = await upstream.text();
  if (!upstream.ok) {
    console.error(`${used} HTTP ${upstream.status}: ${text.slice(0, 300)}`);
    return send(res, 502, { error: { message: `AI provider error (HTTP ${upstream.status})` } });
  }
  const data = JSON.parse(text);
  data.model = MODEL_ID;
  send(res, 200, data);
}

http
  .createServer(async (req, res) => {
    try {
      if (req.method === "GET" && req.url === "/healthz") return send(res, 200, { ok: true });
      if (!authorised(req)) return send(res, 401, { error: { message: "unauthorised" } });
      if (req.method === "GET" && req.url === "/v1/models")
        return send(res, 200, { object: "list", data: [{ id: MODEL_ID, object: "model", owned_by: "oraflows" }] });
      if (req.method === "POST" && req.url === "/v1/chat/completions") return await chat(req, res);
      send(res, 404, { error: { message: "not found" } });
    } catch (e) {
      console.error(`request failed: ${e.message}`);
      if (!res.headersSent) send(res, e.status || 500, { error: { message: "gateway error" } });
    }
  })
  .listen(PORT, () => console.log(`ora-assistant gateway on :${PORT}`));
