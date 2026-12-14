import { lookup as dnsLookup } from "node:dns/promises";
import { request as httpsRequest } from "node:https";
import { isIP } from "node:net";
import { blockedReason } from "./ip.js";
import { TLS_GROUPS, TLS_MIN_VERSION } from "./tls-policy.js";

// Outbound HTTP for webhooks, wake calls, version checks and OIDC. Rules:
// - https only, no user:password in the URL
// - the host is resolved here and every address must be public
// - the connection goes to the address that was checked (no second lookup, so no DNS rebinding)
// - redirects are never followed
// - one deadline for the whole call and a hard limit on the response size

export type SafeFetchErrorCode =
  | "invalid_url"
  | "not_https"
  | "blocked_address"
  | "dns_failed"
  | "redirect"
  | "timeout"
  | "too_large"
  | "network";

export class SafeFetchError extends Error {
  readonly code: SafeFetchErrorCode;
  constructor(code: SafeFetchErrorCode, message: string) {
    super(message);
    this.name = "SafeFetchError";
    this.code = code;
  }
}

export interface ResolvedAddress {
  address: string;
  family: 4 | 6;
}
export type Resolver = (hostname: string) => Promise<ResolvedAddress[]>;

export interface TransportRequest {
  url: URL;
  /** The checked address to connect to. The URL host is still used for TLS name and Host header. */
  address: string;
  family: 4 | 6;
  method: string;
  headers: Record<string, string>;
  body?: Uint8Array;
  signal: AbortSignal;
}
export interface TransportResponse {
  status: number;
  headers: Record<string, string>;
  body: AsyncIterable<Uint8Array>;
}
export type Transport = (request: TransportRequest) => Promise<TransportResponse>;

export interface SafeFetchDeps {
  resolve?: Resolver;
  transport?: Transport;
}

export interface SafeFetchOptions {
  method?: string;
  headers?: Record<string, string>;
  body?: string | Uint8Array;
  /** Whole call, including DNS and reading the body. Default 10 s. */
  timeoutMs?: number;
  /** Default 1 MiB. */
  maxResponseBytes?: number;
}

export interface SafeFetchResponse {
  status: number;
  /** Header names in lower case. */
  headers: Record<string, string>;
  body: Uint8Array;
  text(): string;
  json(): unknown;
}

export const DEFAULT_TIMEOUT_MS = 10_000;
export const DEFAULT_MAX_RESPONSE_BYTES = 1024 * 1024;

export const defaultResolver: Resolver = async (hostname) => {
  const found = await dnsLookup(hostname, { all: true, verbatim: true });
  return found.map((f) => ({ address: f.address, family: f.family === 6 ? 6 : 4 }));
};

/** Real transport: node:https, connecting to the pinned address. TLS still checks the URL host name. */
export const defaultTransport: Transport = (req) =>
  new Promise<TransportResponse>((resolve, reject) => {
    const r = httpsRequest(
      {
        protocol: "https:",
        hostname: req.url.hostname.replace(/^\[|\]$/g, ""),
        port: req.url.port || 443,
        path: `${req.url.pathname}${req.url.search}`,
        method: req.method,
        headers: req.headers,
        agent: false,
        ecdhCurve: TLS_GROUPS,
        minVersion: TLS_MIN_VERSION,
        signal: req.signal,
        // The one and only lookup: return the address that was already checked.
        lookup: (_host, options, callback) => {
          if (options && typeof options === "object" && options.all) {
            (callback as (e: Error | null, a: { address: string; family: number }[]) => void)(null, [
              { address: req.address, family: req.family },
            ]);
          } else {
            (callback as (e: Error | null, a: string, f: number) => void)(null, req.address, req.family);
          }
        },
      },
      (res) => {
        const headers: Record<string, string> = {};
        for (const [name, value] of Object.entries(res.headers)) {
          if (value !== undefined)
            headers[name.toLowerCase()] = Array.isArray(value) ? value.join(", ") : value;
        }
        resolve({ status: res.statusCode ?? 0, headers, body: res });
      },
    );
    r.on("error", reject);
    r.end(req.body);
  });

class Deadline {
  readonly controller = new AbortController();
  timedOut = false;
  private timer: ReturnType<typeof setTimeout>;
  constructor(ms: number) {
    this.timer = setTimeout(() => {
      this.timedOut = true;
      this.controller.abort();
    }, ms);
  }
  clear(): void {
    clearTimeout(this.timer);
  }
  /** Rejects when the deadline passes, so slow DNS cannot hold us. */
  race<T>(promise: Promise<T>): Promise<T> {
    const { signal } = this.controller;
    return new Promise<T>((resolve, reject) => {
      const onAbort = () => reject(new SafeFetchError("timeout", "The request timed out"));
      if (signal.aborted) return onAbort();
      signal.addEventListener("abort", onAbort, { once: true });
      promise.then(
        (v) => {
          signal.removeEventListener("abort", onAbort);
          resolve(v);
        },
        (e) => {
          signal.removeEventListener("abort", onAbort);
          reject(e);
        },
      );
    });
  }
}

function parseUrl(input: string | URL): URL {
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    throw new SafeFetchError("invalid_url", "Not a valid URL");
  }
  if (url.protocol !== "https:") throw new SafeFetchError("not_https", "Only https URLs are allowed");
  if (url.username || url.password)
    throw new SafeFetchError("invalid_url", "User and password in a URL are not allowed");
  if (!url.hostname) throw new SafeFetchError("invalid_url", "The URL has no host");
  return url;
}

async function resolveChecked(url: URL, resolve: Resolver, deadline: Deadline): Promise<ResolvedAddress> {
  const host = url.hostname.replace(/^\[|\]$/g, "");
  const literal = isIP(host);
  let addresses: ResolvedAddress[];
  if (literal) {
    addresses = [{ address: host, family: literal === 6 ? 6 : 4 }];
  } else {
    try {
      addresses = await deadline.race(resolve(host));
    } catch (e) {
      if (e instanceof SafeFetchError) throw e;
      throw new SafeFetchError("dns_failed", `Could not resolve ${host}`);
    }
  }
  if (addresses.length === 0) throw new SafeFetchError("dns_failed", `No address for ${host}`);
  // Every answer must be public. One bad answer refuses the whole host.
  for (const a of addresses) {
    const reason = blockedReason(a.address);
    if (reason) throw new SafeFetchError("blocked_address", `${host} resolves to a ${reason} address`);
  }
  return addresses[0] as ResolvedAddress;
}

export async function safeFetch(
  input: string | URL,
  options: SafeFetchOptions = {},
  deps: SafeFetchDeps = {},
): Promise<SafeFetchResponse> {
  const url = parseUrl(input);
  const resolve = deps.resolve ?? defaultResolver;
  const transport = deps.transport ?? defaultTransport;
  const maxBytes = options.maxResponseBytes ?? DEFAULT_MAX_RESPONSE_BYTES;
  const deadline = new Deadline(options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  try {
    const target = await resolveChecked(url, resolve, deadline);
    const body = typeof options.body === "string" ? new TextEncoder().encode(options.body) : options.body;
    const headers: Record<string, string> = { ...options.headers };
    if (body && !Object.keys(headers).some((h) => h.toLowerCase() === "content-length")) {
      headers["content-length"] = String(body.byteLength);
    }
    let response: TransportResponse;
    try {
      response = await deadline.race(
        transport({
          url,
          address: target.address,
          family: target.family,
          method: (options.method ?? "GET").toUpperCase(),
          headers,
          body,
          signal: deadline.controller.signal,
        }),
      );
    } catch (e) {
      throw fail(e, deadline);
    }
    if (response.status >= 300 && response.status < 400) {
      deadline.controller.abort();
      throw new SafeFetchError("redirect", `Redirects are not followed (status ${response.status})`);
    }
    const lowered: Record<string, string> = {};
    for (const [k, v] of Object.entries(response.headers)) lowered[k.toLowerCase()] = v;
    const declared = Number(lowered["content-length"]);
    if (Number.isFinite(declared) && declared > maxBytes) {
      deadline.controller.abort();
      throw new SafeFetchError("too_large", `The response is larger than ${maxBytes} bytes`);
    }
    const bytes = await readLimited(response.body, maxBytes, deadline);
    return {
      status: response.status,
      headers: lowered,
      body: bytes,
      text: () => new TextDecoder().decode(bytes),
      json: () => JSON.parse(new TextDecoder().decode(bytes)) as unknown,
    };
  } finally {
    deadline.clear();
  }
}

function fail(e: unknown, deadline: Deadline): SafeFetchError {
  if (e instanceof SafeFetchError) return e;
  if (deadline.timedOut) return new SafeFetchError("timeout", "The request timed out");
  return new SafeFetchError("network", e instanceof Error ? e.message : "Network error");
}

async function readLimited(
  body: AsyncIterable<Uint8Array>,
  maxBytes: number,
  deadline: Deadline,
): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    const iterator = body[Symbol.asyncIterator]();
    for (;;) {
      const next = await deadline.race(iterator.next());
      if (next.done) break;
      total += next.value.byteLength;
      if (total > maxBytes) {
        deadline.controller.abort();
        void iterator.return?.();
        throw new SafeFetchError("too_large", `The response is larger than ${maxBytes} bytes`);
      }
      chunks.push(next.value);
    }
  } catch (e) {
    throw fail(e, deadline);
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return out;
}

/** Binds the dependencies once (handy for tests and for passing one fetch around). */
export function createSafeFetch(deps: SafeFetchDeps = {}) {
  return (input: string | URL, options: SafeFetchOptions = {}) => safeFetch(input, options, deps);
}
