import { createHmac, timingSafeEqual } from "node:crypto";
import { SIGNATURE_TOLERANCE_SECONDS } from "@orahub/contracts";

// Header format: `t=<unix seconds>,v1=<hex hmac-sha256 of "<t>.<raw body>">`.
// Used for product requests (product key) and webhooks (webhook secret).

export type SignatureFailure =
  "missing_header" | "malformed_header" | "timestamp_out_of_range" | "bad_signature";

export type VerifyResult = { ok: true; timestamp: number } | { ok: false; reason: SignatureFailure };

type Bytes = string | Uint8Array;

function hmacHex(secret: Bytes, timestamp: number, body: Bytes): string {
  return createHmac("sha256", secret).update(`${timestamp}.`).update(body).digest("hex");
}

/** Builds the header value for a raw body. `nowSeconds` is injectable for tests. */
export function signBody(
  secret: Bytes,
  body: Bytes,
  nowSeconds: number = Math.floor(Date.now() / 1000),
): string {
  if (secret.length === 0) throw new Error("Signing secret is empty");
  const t = Math.trunc(nowSeconds);
  return `t=${t},v1=${hmacHex(secret, t, body)}`;
}

/** Parses the header. Several `v1=` values are allowed (secret rotation). */
export function parseSignatureHeader(header: string): { timestamp: number; signatures: string[] } | null {
  let timestamp: number | null = null;
  const signatures: string[] = [];
  for (const part of header.split(",")) {
    const eq = part.indexOf("=");
    if (eq < 1) return null;
    const name = part.slice(0, eq).trim();
    const value = part.slice(eq + 1).trim();
    if (name === "t") {
      if (!/^\d{1,12}$/.test(value) || timestamp !== null) return null;
      timestamp = Number(value);
    } else if (name === "v1") {
      signatures.push(value);
    }
    // Unknown names are ignored so the format can grow.
  }
  if (timestamp === null || signatures.length === 0) return null;
  return { timestamp, signatures };
}

export interface VerifyOptions {
  secret: Bytes;
  /** The value of the X-OraHub-Signature header (undefined when missing). */
  header: string | null | undefined;
  /** The exact bytes received. Never a re-serialised JSON body. */
  body: Bytes;
  nowSeconds?: number;
  toleranceSeconds?: number;
}

export function verifySignature(options: VerifyOptions): VerifyResult {
  const { secret, header, body } = options;
  const now = options.nowSeconds ?? Math.floor(Date.now() / 1000);
  const tolerance = options.toleranceSeconds ?? SIGNATURE_TOLERANCE_SECONDS;
  if (!header) return { ok: false, reason: "missing_header" };
  const parsed = parseSignatureHeader(header);
  if (!parsed) return { ok: false, reason: "malformed_header" };
  if (secret.length === 0) return { ok: false, reason: "bad_signature" };
  if (Math.abs(now - parsed.timestamp) > tolerance) return { ok: false, reason: "timestamp_out_of_range" };
  const expected = Buffer.from(hmacHex(secret, parsed.timestamp, body), "hex");
  let match = false;
  for (const candidate of parsed.signatures) {
    // Check every candidate so timing does not tell which one was close.
    if (!/^[0-9a-fA-F]{64}$/.test(candidate)) continue;
    if (timingSafeEqual(Buffer.from(candidate, "hex"), expected)) match = true;
  }
  return match ? { ok: true, timestamp: parsed.timestamp } : { ok: false, reason: "bad_signature" };
}
