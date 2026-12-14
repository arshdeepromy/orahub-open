import { createHmac, randomBytes } from "node:crypto";
import { safeEqual, sha256Hex } from "./hash.js";

// Session tokens: 32 random bytes. The browser gets the token in a cookie; the database stores
// only its sha256 hash, so a database leak does not give anyone a session.

export const SESSION_TOKEN_PREFIX = "ohs_";
const SESSION_TOKEN_PATTERN = /^ohs_[A-Za-z0-9_-]{43}$/;

export interface NewSessionToken {
  /** Give this to the browser. Never store it. */
  token: string;
  /** Store this (hex sha256). */
  hash: string;
}

export function createSessionToken(): NewSessionToken {
  const token = `${SESSION_TOKEN_PREFIX}${randomBytes(32).toString("base64url")}`;
  return { token, hash: sha256Hex(token) };
}

/** The value to look up in the database for a presented token, or null if it cannot be one of ours. */
export function hashSessionToken(token: string): string | null {
  return SESSION_TOKEN_PATTERN.test(token) ? sha256Hex(token) : null;
}

/** Constant-time check of a presented token against a stored hash. */
export function sessionMatches(token: string, storedHash: string): boolean {
  const hash = hashSessionToken(token);
  return hash !== null && safeEqual(hash, storedHash);
}

// CSRF: the token is an HMAC of the session token, so it needs no storage. A page on another site
// can make the browser send the cookie but cannot compute this value.

const CSRF_LABEL = "orahub-csrf-v1";
export const CSRF_HEADER = "X-OraHub-CSRF";

export function createCsrfToken(sessionToken: string): string {
  return createHmac("sha256", sessionToken).update(CSRF_LABEL).digest("base64url");
}

export function verifyCsrfToken(sessionToken: string, presented: string | null | undefined): boolean {
  if (!presented || !SESSION_TOKEN_PATTERN.test(sessionToken)) return false;
  return safeEqual(createCsrfToken(sessionToken), presented);
}

/** Methods that change nothing and need no CSRF token. */
export function isSafeMethod(method: string): boolean {
  return ["GET", "HEAD", "OPTIONS"].includes(method.toUpperCase());
}

/** Second line of defence: the Origin header of a state-changing request must be our own origin. */
export function originAllowed(origin: string | null | undefined, allowedOrigin: string): boolean {
  if (!origin) return false;
  try {
    return new URL(origin).origin === new URL(allowedOrigin).origin;
  } catch {
    return false;
  }
}
