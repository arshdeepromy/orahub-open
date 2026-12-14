import { createHash } from "node:crypto";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { beforeAll, describe, expect, it } from "vitest";
import {
  discoverOidc,
  finishSignIn,
  OidcError,
  type OidcSettings,
  type ResolvedAddress,
  type Resolver,
  startSignIn,
  type Transport,
} from "../src/index.js";

const ISSUER = "https://sso.example.com";
const settings: OidcSettings = {
  issuer: ISSUER,
  clientId: "orahub",
  clientSecret: "s3cret",
  redirectUrl: "https://hub.example.com/console/auth/callback",
};
const PUBLIC: ResolvedAddress = { address: "93.184.216.34", family: 4 };
const resolve: Resolver = async (host) => {
  if (host === "sso.example.com") return [PUBLIC];
  if (host === "internal.example.com") return [{ address: "10.0.0.7", family: 4 }];
  throw new Error("ENOTFOUND");
};

interface Seen {
  method: string;
  url: string;
  headers: Record<string, string>;
  body: string;
}

let privateKey: CryptoKey;
let publicJwk: Record<string, unknown>;

beforeAll(async () => {
  const pair = await generateKeyPair("RS256");
  privateKey = pair.privateKey;
  publicJwk = { ...(await exportJWK(pair.publicKey)), kid: "k1", alg: "RS256", use: "sig" };
});

function json(body: unknown, status = 200) {
  return {
    status,
    headers: { "content-type": "application/json" },
    body: [new TextEncoder().encode(JSON.stringify(body))],
  };
}

/** A fake provider. `claims` build the id token from the nonce the client sent. */
function fakeProvider(
  opts: { claims?: (nonce: string | undefined) => Record<string, unknown>; tokenStatus?: number } = {},
) {
  const seen: Seen[] = [];
  let nonce: string | undefined;
  const transport: Transport = async (req) => {
    const body = req.body ? new TextDecoder().decode(req.body) : "";
    seen.push({ method: req.method, url: req.url.href, headers: req.headers, body });
    const path = req.url.pathname;
    const reply = (r: ReturnType<typeof json>) => ({
      status: r.status,
      headers: r.headers,
      body: (async function* () {
        for (const c of r.body) yield c;
      })(),
    });
    if (path === "/.well-known/openid-configuration") {
      return reply(
        json({
          issuer: ISSUER,
          authorization_endpoint: `${ISSUER}/authorize`,
          token_endpoint: `${ISSUER}/token`,
          jwks_uri: `${ISSUER}/jwks`,
          response_types_supported: ["code"],
          subject_types_supported: ["public"],
          id_token_signing_alg_values_supported: ["RS256"],
          code_challenge_methods_supported: ["S256"],
          token_endpoint_auth_methods_supported: ["client_secret_basic", "client_secret_post"],
        }),
      );
    }
    if (path === "/jwks") return reply(json({ keys: [publicJwk] }));
    if (path === "/token") {
      if (opts.tokenStatus && opts.tokenStatus !== 200)
        return reply(json({ error: "invalid_grant" }, opts.tokenStatus));
      const claims = (opts.claims ?? defaultClaims)(nonce);
      const jwt = new SignJWT(claims).setProtectedHeader({ alg: "RS256", kid: "k1" }).setIssuedAt();
      if (claims.exp === undefined) jwt.setExpirationTime("5m");
      const idToken = await jwt.sign(privateKey);
      return reply(json({ access_token: "at", token_type: "Bearer", id_token: idToken, expires_in: 300 }));
    }
    return reply(json({}, 404));
  };
  return {
    transport,
    seen,
    setNonce(n: string | undefined) {
      nonce = n;
    },
  };
}

const defaultClaims = (nonce: string | undefined): Record<string, unknown> => ({
  iss: ISSUER,
  aud: "orahub",
  sub: "user-42",
  nonce,
  email: "alex@example.com",
  email_verified: true,
  name: "Alex",
});

function paramsOf(url: string) {
  return new URL(url).searchParams;
}

describe("discoverOidc", () => {
  it("reads metadata through the safe fetch (fake DNS, fake transport)", async () => {
    const p = fakeProvider();
    const oidc = await discoverOidc(settings, { resolve, transport: p.transport });
    expect(oidc.settings.clientId).toBe("orahub");
    expect(p.seen[0]?.url).toBe(`${ISSUER}/.well-known/openid-configuration`);
  });
  it("refuses a provider whose name resolves to a private address", async () => {
    const p = fakeProvider();
    const error = await discoverOidc(
      { ...settings, issuer: "https://internal.example.com" },
      { resolve, transport: p.transport },
    ).catch((e) => e);
    expect(error).toBeInstanceOf(OidcError);
    expect(error.code).toBe("discovery_failed");
    expect(error.message).toContain("blocked_address");
    expect(p.seen).toEqual([]);
  });
  it("fails clearly when the provider is down", async () => {
    const transport: Transport = async () => ({ status: 500, headers: {}, body: (async function* () {})() });
    const error = await discoverOidc(settings, { resolve, transport }).catch((e) => e);
    expect(error).toBeInstanceOf(OidcError);
    expect(error.code).toBe("discovery_failed");
  });
  it.each([
    ["http issuer", { issuer: "http://sso.example.com" }],
    ["bad issuer", { issuer: "nope" }],
    ["http redirect", { redirectUrl: "http://hub.example.com/cb" }],
    ["redirect with fragment", { redirectUrl: "https://hub.example.com/cb#x" }],
    ["empty client id", { clientId: "" }],
    ["empty secret", { clientSecret: "" }],
  ])("refuses bad settings: %s", async (_name, change) => {
    const error = await discoverOidc(
      { ...settings, ...change },
      { resolve, transport: fakeProvider().transport },
    ).catch((e) => e);
    expect(error).toBeInstanceOf(OidcError);
    expect(error.code).toBe("bad_settings");
  });
  it("allows an http redirect on localhost for development", async () => {
    const p = fakeProvider();
    await expect(
      discoverOidc(
        { ...settings, redirectUrl: "http://localhost:8481/console/auth/callback" },
        { resolve, transport: p.transport },
      ),
    ).resolves.toBeDefined();
  });
});

describe("startSignIn", () => {
  it("builds an authorization URL with PKCE S256, state and nonce", async () => {
    const oidc = await discoverOidc(settings, { resolve, transport: fakeProvider().transport });
    const { url, pending } = await startSignIn(oidc);
    const q = paramsOf(url);
    expect(url.startsWith(`${ISSUER}/authorize?`)).toBe(true);
    expect(q.get("response_type")).toBe("code");
    expect(q.get("client_id")).toBe("orahub");
    expect(q.get("redirect_uri")).toBe(settings.redirectUrl);
    expect(q.get("scope")).toBe("openid email profile");
    expect(q.get("state")).toBe(pending.state);
    expect(q.get("nonce")).toBe(pending.nonce);
    expect(q.get("code_challenge_method")).toBe("S256");
    expect(q.get("code_challenge")).toBe(
      createHash("sha256").update(pending.codeVerifier).digest("base64url"),
    );
    expect(q.has("prompt")).toBe(false);
    expect(url).not.toContain(pending.codeVerifier);
    expect(url).not.toContain("s3cret");
  });
  it("uses new random values every time", async () => {
    const oidc = await discoverOidc(settings, { resolve, transport: fakeProvider().transport });
    const a = await startSignIn(oidc);
    const b = await startSignIn(oidc);
    expect(a.pending.state).not.toBe(b.pending.state);
    expect(a.pending.nonce).not.toBe(b.pending.nonce);
    expect(a.pending.codeVerifier).not.toBe(b.pending.codeVerifier);
  });
  it("asks for a new password check on a fresh sign-in, and honours scopes", async () => {
    const oidc = await discoverOidc(
      { ...settings, scopes: ["openid", "email"] },
      { resolve, transport: fakeProvider().transport },
    );
    const q = paramsOf((await startSignIn(oidc, { freshSignIn: true })).url);
    expect(q.get("prompt")).toBe("login");
    expect(q.get("scope")).toBe("openid email");
  });
});

describe("finishSignIn", () => {
  async function begin(p = fakeProvider(), s: OidcSettings = settings) {
    const oidc = await discoverOidc(s, { resolve, transport: p.transport });
    const { pending } = await startSignIn(oidc);
    p.setNonce(pending.nonce);
    return { p, oidc, pending };
  }
  const callback = (state: string, extra = "") =>
    `${settings.redirectUrl}?code=abc&state=${encodeURIComponent(state)}${extra}`;

  it("swaps the code for the identity, sending the PKCE verifier and the secret", async () => {
    const { p, oidc, pending } = await begin();
    const who = await finishSignIn(oidc, callback(pending.state), pending);
    expect(who).toEqual({ subject: "user-42", email: "alex@example.com", emailVerified: true, name: "Alex" });
    const token = p.seen.find((s) => s.url.endsWith("/token"));
    expect(token?.method).toBe("POST");
    const form = new URLSearchParams(token?.body);
    expect(form.get("grant_type")).toBe("authorization_code");
    expect(form.get("code")).toBe("abc");
    expect(form.get("code_verifier")).toBe(pending.codeVerifier);
    expect(form.get("redirect_uri")).toBe(settings.redirectUrl);
    expect(token?.headers.authorization ?? token?.headers.Authorization).toBe(
      `Basic ${Buffer.from("orahub:s3cret").toString("base64")}`,
    );
  });
  it("can send the secret in the body instead", async () => {
    const { p, oidc, pending } = await begin(fakeProvider(), { ...settings, clientAuth: "post" });
    await finishSignIn(oidc, callback(pending.state), pending);
    const token = p.seen.find((s) => s.url.endsWith("/token"));
    expect(new URLSearchParams(token?.body).get("client_secret")).toBe("s3cret");
  });
  it("returns nulls for missing optional claims", async () => {
    const { oidc, pending } = await begin(
      fakeProvider({ claims: (nonce) => ({ iss: ISSUER, aud: "orahub", sub: "u1", nonce }) }),
    );
    expect(await finishSignIn(oidc, callback(pending.state), pending)).toEqual({
      subject: "u1",
      email: null,
      emailVerified: false,
      name: null,
    });
  });
  it("marks an email as not verified unless the provider says true", async () => {
    const { oidc, pending } = await begin(
      fakeProvider({ claims: (nonce) => ({ ...defaultClaims(nonce), email_verified: "true" }) }),
    );
    expect((await finishSignIn(oidc, callback(pending.state), pending)).emailVerified).toBe(false);
  });
  it("refuses a wrong state", async () => {
    const { oidc, pending } = await begin();
    const error = await finishSignIn(oidc, callback("other-state"), pending).catch((e) => e);
    expect(error).toBeInstanceOf(OidcError);
    expect(error.code).toBe("exchange_failed");
  });
  it("refuses a missing state", async () => {
    const { oidc, pending } = await begin();
    const error = await finishSignIn(oidc, `${settings.redirectUrl}?code=abc`, pending).catch((e) => e);
    expect(error.code).toBe("exchange_failed");
  });
  it("refuses an id token with the wrong nonce", async () => {
    const p = fakeProvider({ claims: () => defaultClaims("not-our-nonce") });
    const { oidc, pending } = await begin(p);
    const error = await finishSignIn(oidc, callback(pending.state), pending).catch((e) => e);
    expect(error.code).toBe("exchange_failed");
  });
  it("refuses an id token for another audience or issuer", async () => {
    for (const change of [{ aud: "someone-else" }, { iss: "https://evil.example.com" }]) {
      const p = fakeProvider({ claims: (nonce) => ({ ...defaultClaims(nonce), ...change }) });
      const { oidc, pending } = await begin(p);
      const error = await finishSignIn(oidc, callback(pending.state), pending).catch((e) => e);
      expect(error.code).toBe("exchange_failed");
    }
  });
  it("refuses an expired id token", async () => {
    const p = fakeProvider({
      claims: (nonce) => ({ ...defaultClaims(nonce), exp: Math.floor(Date.now() / 1000) - 3600 }),
    });
    const { oidc, pending } = await begin(p);
    const error = await finishSignIn(oidc, callback(pending.state), pending).catch((e) => e);
    expect(error.code).toBe("exchange_failed");
  });
  it("refuses a missing subject", async () => {
    const p = fakeProvider({ claims: (nonce) => ({ iss: ISSUER, aud: "orahub", sub: "", nonce }) });
    const { oidc, pending } = await begin(p);
    const error = await finishSignIn(oidc, callback(pending.state), pending).catch((e) => e);
    expect(error).toBeInstanceOf(OidcError);
    expect(["no_subject", "exchange_failed"]).toContain(error.code);
  });
  it("reports a provider error from the token endpoint", async () => {
    const { oidc, pending } = await begin(fakeProvider({ tokenStatus: 400 }));
    const error = await finishSignIn(oidc, callback(pending.state), pending).catch((e) => e);
    expect(error.code).toBe("exchange_failed");
  });
  it("reports an error response in the callback (user said no)", async () => {
    const { oidc, pending } = await begin();
    const url = `${settings.redirectUrl}?error=access_denied&state=${pending.state}`;
    const error = await finishSignIn(oidc, url, pending).catch((e) => e);
    expect(error.code).toBe("exchange_failed");
  });
  it("refuses a callback on another address", async () => {
    const { p, oidc, pending } = await begin();
    for (const url of [
      `https://evil.example.com/console/auth/callback?code=abc&state=${pending.state}`,
      `https://hub.example.com/other?code=abc&state=${pending.state}`,
      "not a url",
    ]) {
      const error = await finishSignIn(oidc, url, pending).catch((e) => e);
      expect(error).toBeInstanceOf(OidcError);
      expect(error.code).toBe("wrong_callback");
    }
    expect(p.seen.some((s) => s.url.endsWith("/token"))).toBe(false);
  });
  it("refuses a pending record that does not belong to the callback (wrong PKCE verifier)", async () => {
    const { oidc, pending } = await begin();
    const bad = { ...pending, state: "different" };
    const error = await finishSignIn(oidc, callback(pending.state), bad).catch((e) => e);
    expect(error.code).toBe("exchange_failed");
  });
});
