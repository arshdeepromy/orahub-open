import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { parseSignatureHeader, signBody, verifySignature } from "../src/index.js";

const secret = "ohw_test-secret";
const body = '{"event":"test","n":1}';
const now = 1_800_000_000;

describe("signBody", () => {
  it("builds t=...,v1=<hmac of 't.body'>", () => {
    const header = signBody(secret, body, now);
    const expected = createHmac("sha256", secret).update(`${now}.${body}`).digest("hex");
    expect(header).toBe(`t=${now},v1=${expected}`);
  });
  it("signs bytes the same as the equal string", () => {
    expect(signBody(secret, new TextEncoder().encode(body), now)).toBe(signBody(secret, body, now));
  });
  it("refuses an empty secret", () => {
    expect(() => signBody("", body, now)).toThrow();
  });
});

describe("verifySignature", () => {
  const good = signBody(secret, body, now);
  it("accepts a good signature", () => {
    expect(verifySignature({ secret, header: good, body, nowSeconds: now })).toEqual({
      ok: true,
      timestamp: now,
    });
  });
  it("accepts inside the 300 s window on both sides, and refuses outside", () => {
    expect(verifySignature({ secret, header: good, body, nowSeconds: now + 300 }).ok).toBe(true);
    expect(verifySignature({ secret, header: good, body, nowSeconds: now - 300 }).ok).toBe(true);
    expect(verifySignature({ secret, header: good, body, nowSeconds: now + 301 })).toEqual({
      ok: false,
      reason: "timestamp_out_of_range",
    });
    expect(verifySignature({ secret, header: good, body, nowSeconds: now - 301 })).toEqual({
      ok: false,
      reason: "timestamp_out_of_range",
    });
  });
  it("honours a custom tolerance", () => {
    expect(
      verifySignature({ secret, header: good, body, nowSeconds: now + 10, toleranceSeconds: 5 }).ok,
    ).toBe(false);
  });
  it("refuses a changed body, wrong secret, changed timestamp", () => {
    expect(verifySignature({ secret, header: good, body: `${body} `, nowSeconds: now })).toEqual({
      ok: false,
      reason: "bad_signature",
    });
    expect(verifySignature({ secret: "other", header: good, body, nowSeconds: now }).ok).toBe(false);
    const moved = good.replace(`t=${now}`, `t=${now + 1}`);
    expect(verifySignature({ secret, header: moved, body, nowSeconds: now }).ok).toBe(false);
  });
  it("refuses a missing header", () => {
    for (const header of [undefined, null, ""]) {
      expect(verifySignature({ secret, header, body, nowSeconds: now })).toEqual({
        ok: false,
        reason: "missing_header",
      });
    }
  });
  it("refuses malformed headers", () => {
    const hex = "a".repeat(64);
    for (const header of [
      "garbage",
      `v1=${hex}`,
      `t=${now}`,
      `t=abc,v1=${hex}`,
      `t=-5,v1=${hex}`,
      `t=${now},t=${now},v1=${hex}`,
      `t=${now},=${hex}`,
    ]) {
      expect(verifySignature({ secret, header, body, nowSeconds: now })).toEqual({
        ok: false,
        reason: "malformed_header",
      });
    }
  });
  it("refuses signatures that are not 64 hex chars or have the wrong length", () => {
    for (const v of ["abc", "zz".repeat(32), "a".repeat(63), "a".repeat(66)]) {
      expect(verifySignature({ secret, header: `t=${now},v1=${v}`, body, nowSeconds: now }).ok).toBe(false);
    }
  });
  it("accepts when any v1 matches (secret rotation) and ignores unknown parts", () => {
    const sig = good.split("v1=")[1];
    const header = `t=${now},v1=${"0".repeat(64)},v1=${sig},v0=old`;
    expect(verifySignature({ secret, header, body, nowSeconds: now }).ok).toBe(true);
  });
  it("is case-insensitive for hex", () => {
    const sig = (good.split("v1=")[1] ?? "").toUpperCase();
    expect(verifySignature({ secret, header: `t=${now},v1=${sig}`, body, nowSeconds: now }).ok).toBe(true);
  });
  it("refuses an empty verify secret even with a signature made with an empty key", () => {
    const forged = `t=${now},v1=${createHmac("sha256", "").update(`${now}.${body}`).digest("hex")}`;
    expect(verifySignature({ secret: "", header: forged, body, nowSeconds: now }).ok).toBe(false);
  });
  it("uses the real clock when none is given", () => {
    const header = signBody(secret, body);
    expect(verifySignature({ secret, header, body }).ok).toBe(true);
  });
});

describe("parseSignatureHeader", () => {
  it("parses spaces around parts", () => {
    expect(parseSignatureHeader(`t=5, v1=${"b".repeat(64)}`)).toEqual({
      timestamp: 5,
      signatures: ["b".repeat(64)],
    });
  });
});
