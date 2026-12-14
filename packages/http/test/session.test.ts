import { describe, expect, it } from "vitest";
import {
  createCsrfToken,
  createSessionToken,
  hashSessionToken,
  isSafeMethod,
  originAllowed,
  safeEqual,
  sessionMatches,
  sha256Hex,
  verifyCsrfToken,
} from "../src/index.js";

describe("session tokens", () => {
  it("are random, prefixed, and the hash is the sha256 of the token", () => {
    const a = createSessionToken();
    const b = createSessionToken();
    expect(a.token).toMatch(/^ohs_[A-Za-z0-9_-]{43}$/);
    expect(a.token).not.toBe(b.token);
    expect(a.hash).toBe(sha256Hex(a.token));
    expect(a.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(a.hash).not.toContain(a.token);
  });
  it("hashSessionToken refuses anything that is not our shape", () => {
    const { token, hash } = createSessionToken();
    expect(hashSessionToken(token)).toBe(hash);
    for (const bad of ["", "ohs_short", token.slice(1), `${token}x`, token.replace("ohs_", "oha_")]) {
      expect(hashSessionToken(bad)).toBeNull();
    }
  });
  it("sessionMatches checks the token against the stored hash only", () => {
    const a = createSessionToken();
    const b = createSessionToken();
    expect(sessionMatches(a.token, a.hash)).toBe(true);
    expect(sessionMatches(a.token, b.hash)).toBe(false);
    expect(sessionMatches("nonsense", a.hash)).toBe(false);
    expect(sessionMatches(a.hash, a.hash)).toBe(false); // the hash is not a login
  });
});

describe("csrf", () => {
  it("is stable per session and different between sessions", () => {
    const a = createSessionToken().token;
    const b = createSessionToken().token;
    expect(createCsrfToken(a)).toBe(createCsrfToken(a));
    expect(createCsrfToken(a)).not.toBe(createCsrfToken(b));
  });
  it("verifies only the matching token", () => {
    const a = createSessionToken().token;
    const b = createSessionToken().token;
    expect(verifyCsrfToken(a, createCsrfToken(a))).toBe(true);
    expect(verifyCsrfToken(a, createCsrfToken(b))).toBe(false);
    expect(verifyCsrfToken(a, "")).toBe(false);
    expect(verifyCsrfToken(a, undefined)).toBe(false);
    expect(verifyCsrfToken(a, null)).toBe(false);
    expect(verifyCsrfToken(a, `${createCsrfToken(a)}x`)).toBe(false);
    expect(verifyCsrfToken("not-a-session", createCsrfToken("not-a-session"))).toBe(false);
  });
  it("does not reveal the session token", () => {
    const a = createSessionToken().token;
    expect(createCsrfToken(a)).not.toContain(a.slice(4, 20));
  });
  it("knows safe methods", () => {
    expect(isSafeMethod("get")).toBe(true);
    expect(isSafeMethod("HEAD")).toBe(true);
    expect(isSafeMethod("OPTIONS")).toBe(true);
    expect(isSafeMethod("POST")).toBe(false);
    expect(isSafeMethod("delete")).toBe(false);
  });
  it("checks the origin header", () => {
    expect(originAllowed("https://hub.example", "https://hub.example/console")).toBe(true);
    expect(originAllowed("https://hub.example:8443", "https://hub.example")).toBe(false);
    expect(originAllowed("http://hub.example", "https://hub.example")).toBe(false);
    expect(originAllowed("https://evil.example", "https://hub.example")).toBe(false);
    expect(originAllowed(null, "https://hub.example")).toBe(false);
    expect(originAllowed("null", "https://hub.example")).toBe(false);
    expect(originAllowed("https://hub.example", "not a url")).toBe(false);
  });
});

describe("safeEqual", () => {
  it("compares strings", () => {
    expect(safeEqual("abc", "abc")).toBe(true);
    expect(safeEqual("abc", "abd")).toBe(false);
    expect(safeEqual("abc", "abcd")).toBe(false);
    expect(safeEqual("", "")).toBe(true);
  });
});
