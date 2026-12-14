// Secrets at rest and key handling. AES-256-GCM with the master key; keys are stored as sha256 hashes.
import { createCipheriv, createDecipheriv, createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";

const VERSION = "v1";
const IV_BYTES = 12;
const KEY_BYTES = 32;

export function generateMasterKey(): string {
  return randomBytes(KEY_BYTES).toString("base64");
}

/** The master key file holds 32 random bytes as base64 text. */
export function parseMasterKey(text: string): Buffer {
  const key = Buffer.from(text.trim(), "base64");
  if (key.length !== KEY_BYTES) throw new Error("The master key must be 32 bytes (base64).");
  return key;
}

export function loadMasterKeyFile(path: string): Buffer {
  return parseMasterKey(readFileSync(path, "utf8"));
}

function checkKey(key: Buffer) {
  if (key.length !== KEY_BYTES) throw new Error("The master key must be 32 bytes.");
}

/** `v1.<iv>.<tag>.<data>`, each part base64url. A new random IV for every call. */
export function seal(plain: string, key: Buffer): string {
  checkKey(key);
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const data = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [VERSION, iv, tag, data]
    .map((part) => (typeof part === "string" ? part : part.toString("base64url")))
    .join(".");
}

/** Throws when the text is not a sealed value, the key is wrong or the value was changed. */
export function open(sealed: string, key: Buffer): string {
  checkKey(key);
  const parts = sealed.split(".");
  if (parts.length !== 4 || parts[0] !== VERSION) throw new Error("Not a sealed value.");
  const [, ivText, tagText, dataText] = parts as [string, string, string, string];
  const iv = Buffer.from(ivText, "base64url");
  const tag = Buffer.from(tagText, "base64url");
  if (iv.length !== IV_BYTES || tag.length !== 16) throw new Error("Not a sealed value.");
  try {
    const decipher = createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(Buffer.from(dataText, "base64url")), decipher.final()]).toString(
      "utf8",
    );
  } catch {
    throw new Error("Could not open the sealed value (wrong key or changed data).");
  }
}

export const KEY_PREFIXES = { product: "ohp_", agent: "oha_", webhook: "ohw_" } as const;
export type KeyKind = keyof typeof KEY_PREFIXES;

export function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

/** A new key: shown once. Keep only `hash`; `id` (prefix plus 8 characters) tells keys apart for staff. */
export function generateKey(kind: KeyKind): { key: string; hash: string; id: string } {
  const prefix = KEY_PREFIXES[kind];
  const key = `${prefix}${randomBytes(32).toString("base64url")}`;
  return { key, hash: sha256(key), id: key.slice(0, prefix.length + 8) };
}

/** Constant-time check of a presented key against the stored hash. */
export function keyMatches(presentedKey: string, storedHash: string | null | undefined): boolean {
  if (!storedHash) return false;
  const a = Buffer.from(sha256(presentedKey), "hex");
  const b = Buffer.from(storedHash, "hex");
  return a.length === b.length && timingSafeEqual(a, b);
}
