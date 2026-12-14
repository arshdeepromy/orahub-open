import * as client from "openid-client";
import { type SafeFetchDeps, SafeFetchError, safeFetch } from "./safe-fetch.js";

// Staff sign-in with OraFlows SSO: OpenID Connect authorization code flow with PKCE.
// All settings come in as arguments (they live in the database, never in the environment).
// Discovery, token and key requests go through safeFetch, so they get the same address checks.

export interface OidcSettings {
  /** Issuer URL, https. */
  issuer: string;
  clientId: string;
  clientSecret: string;
  /** The callback URL registered with the provider, e.g. https://hub.example/console/auth/callback */
  redirectUrl: string;
  /** Default: openid email profile. */
  scopes?: string[];
  /** How the secret is sent to the token endpoint. Default "basic". */
  clientAuth?: "basic" | "post";
  /** Seconds for each call to the provider. Default 10. */
  timeoutSeconds?: number;
}

export type OidcErrorCode =
  "bad_settings" | "discovery_failed" | "wrong_callback" | "exchange_failed" | "no_subject";

export class OidcError extends Error {
  readonly code: OidcErrorCode;
  constructor(code: OidcErrorCode, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "OidcError";
    this.code = code;
  }
}

export interface OidcClient {
  readonly settings: Readonly<OidcSettings>;
  readonly config: client.Configuration;
}

/** What the caller keeps between the redirect and the callback (a short-lived, signed-in-the-server record). */
export interface PendingSignIn {
  state: string;
  nonce: string;
  codeVerifier: string;
}

export interface OidcIdentity {
  /** The provider's stable user id (`sub`). Match staff on this, not on the email. */
  subject: string;
  email: string | null;
  emailVerified: boolean;
  name: string | null;
}

const NO_BODY_STATUS = new Set([101, 204, 205, 304]);

/** Lets openid-client call out through safeFetch. */
export function oidcFetch(deps: SafeFetchDeps, timeoutSeconds: number): client.CustomFetch {
  return async (url, options) => {
    const body =
      options.body === undefined || options.body === null
        ? undefined
        : options.body instanceof URLSearchParams
          ? options.body.toString()
          : typeof options.body === "string"
            ? options.body
            : new Uint8Array(options.body as ArrayBuffer);
    const res = await safeFetch(
      url,
      {
        method: options.method,
        headers: options.headers as Record<string, string>,
        body,
        timeoutMs: timeoutSeconds * 1000,
      },
      deps,
    );
    return new Response(NO_BODY_STATUS.has(res.status) ? null : (res.body as BodyInit), {
      status: res.status,
      headers: res.headers,
    });
  };
}

function checkSettings(s: OidcSettings): void {
  const bad = (m: string) => new OidcError("bad_settings", m);
  let issuer: URL;
  let redirect: URL;
  try {
    issuer = new URL(s.issuer);
    redirect = new URL(s.redirectUrl);
  } catch {
    throw bad("The issuer and the redirect URL must be full URLs");
  }
  if (issuer.protocol !== "https:") throw bad("The issuer must be an https URL");
  const localhost = redirect.hostname === "localhost" || redirect.hostname === "127.0.0.1";
  if (redirect.protocol !== "https:" && !(redirect.protocol === "http:" && localhost)) {
    throw bad("The redirect URL must be https");
  }
  if (redirect.hash) throw bad("The redirect URL must not have a fragment");
  if (!s.clientId) throw bad("The client id is empty");
  if (!s.clientSecret) throw bad("The client secret is empty");
}

/** Reads the provider's metadata. Call once and keep the result; call again when settings change. */
export async function discoverOidc(settings: OidcSettings, deps: SafeFetchDeps = {}): Promise<OidcClient> {
  checkSettings(settings);
  const timeout = settings.timeoutSeconds ?? 10;
  try {
    const config = await client.discovery(
      new URL(settings.issuer),
      settings.clientId,
      { client_secret: settings.clientSecret },
      settings.clientAuth === "post"
        ? client.ClientSecretPost(settings.clientSecret)
        : client.ClientSecretBasic(settings.clientSecret),
      { [client.customFetch]: oidcFetch(deps, timeout) },
    );
    config.timeout = timeout;
    return { settings: { ...settings }, config };
  } catch (e) {
    throw new OidcError("discovery_failed", describe("Could not read the sign-in provider settings", e), {
      cause: e,
    });
  }
}

export interface StartOptions {
  /** Ask the provider for a new password check (for approving a merge). */
  freshSignIn?: boolean;
}

/** Step 1: the URL to send the browser to, and the values to keep until the callback. */
export async function startSignIn(
  oidc: OidcClient,
  options: StartOptions = {},
): Promise<{ url: string; pending: PendingSignIn }> {
  const pending: PendingSignIn = {
    state: client.randomState(),
    nonce: client.randomNonce(),
    codeVerifier: client.randomPKCECodeVerifier(),
  };
  const params: Record<string, string> = {
    redirect_uri: oidc.settings.redirectUrl,
    scope: (oidc.settings.scopes ?? ["openid", "email", "profile"]).join(" "),
    response_type: "code",
    state: pending.state,
    nonce: pending.nonce,
    code_challenge: await client.calculatePKCECodeChallenge(pending.codeVerifier),
    code_challenge_method: "S256",
  };
  if (options.freshSignIn) params.prompt = "login";
  const url = client.buildAuthorizationUrl(oidc.config, params);
  return { url: url.href, pending };
}

/**
 * Step 2: check the callback and swap the code for the identity.
 * `callbackUrl` is the full URL the browser came back to. Its address must be the registered redirect URL.
 * The pending values must be used once and then deleted by the caller.
 */
export async function finishSignIn(
  oidc: OidcClient,
  callbackUrl: string | URL,
  pending: PendingSignIn,
): Promise<OidcIdentity> {
  let incoming: URL;
  try {
    incoming = new URL(callbackUrl);
  } catch {
    throw new OidcError("wrong_callback", "The callback is not a URL");
  }
  const registered = new URL(oidc.settings.redirectUrl);
  if (incoming.origin !== registered.origin || incoming.pathname !== registered.pathname) {
    throw new OidcError("wrong_callback", "The callback address is not the registered redirect URL");
  }
  // Use the registered address plus the returned parameters, never a host taken from request headers.
  const current = new URL(registered.href);
  current.search = incoming.search;
  let tokens: Awaited<ReturnType<typeof client.authorizationCodeGrant>>;
  try {
    tokens = await client.authorizationCodeGrant(oidc.config, current, {
      pkceCodeVerifier: pending.codeVerifier,
      expectedState: pending.state,
      expectedNonce: pending.nonce,
      idTokenExpected: true,
    });
  } catch (e) {
    throw new OidcError("exchange_failed", describe("Sign-in could not be completed", e), { cause: e });
  }
  const claims = tokens.claims();
  if (!claims || typeof claims.sub !== "string" || claims.sub === "") {
    throw new OidcError("no_subject", "The provider did not return a user id");
  }
  return {
    subject: claims.sub,
    email: typeof claims.email === "string" ? claims.email : null,
    emailVerified: claims.email_verified === true,
    name: typeof claims.name === "string" ? claims.name : null,
  };
}

function describe(prefix: string, e: unknown): string {
  if (e instanceof SafeFetchError) return `${prefix}: ${e.code}`;
  const cause = e instanceof Error && e.cause instanceof SafeFetchError ? e.cause : null;
  if (cause) return `${prefix}: ${cause.code}`;
  return `${prefix}: ${e instanceof Error ? e.message : "unknown error"}`;
}
