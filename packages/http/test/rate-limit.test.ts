import { describe, expect, it } from "vitest";
import { createRateLimiter } from "../src/index.js";

function clock(start = 1000) {
  let t = start;
  return { now: () => t, advance: (ms: number) => (t += ms) };
}

describe("createRateLimiter", () => {
  it("allows up to the limit then refuses with a retry time", () => {
    const c = clock();
    const rl = createRateLimiter({ limit: 3, windowMs: 1000, now: c.now });
    expect(rl.hit("a")).toEqual({ allowed: true, remaining: 2, retryAfterMs: 0 });
    expect(rl.hit("a").remaining).toBe(1);
    expect(rl.hit("a").remaining).toBe(0);
    c.advance(400);
    expect(rl.hit("a")).toEqual({ allowed: false, remaining: 0, retryAfterMs: 600 });
  });
  it("starts a new window after the time passes", () => {
    const c = clock();
    const rl = createRateLimiter({ limit: 1, windowMs: 1000, now: c.now });
    rl.hit("a");
    expect(rl.hit("a").allowed).toBe(false);
    c.advance(1000);
    expect(rl.hit("a").allowed).toBe(true);
  });
  it("keeps keys apart", () => {
    const rl = createRateLimiter({ limit: 1, windowMs: 1000, now: clock().now });
    expect(rl.hit("a").allowed).toBe(true);
    expect(rl.hit("b").allowed).toBe(true);
    expect(rl.hit("a").allowed).toBe(false);
  });
  it("peek does not count and reset clears", () => {
    const rl = createRateLimiter({ limit: 1, windowMs: 1000, now: clock().now });
    expect(rl.peek("a")).toEqual({ allowed: true, remaining: 1, retryAfterMs: 0 });
    expect(rl.size()).toBe(0);
    rl.hit("a");
    expect(rl.peek("a").allowed).toBe(false);
    expect(rl.peek("a").retryAfterMs).toBe(1000);
    rl.reset("a");
    expect(rl.hit("a").allowed).toBe(true);
  });
  it("peek shows allowed when the window has passed", () => {
    const c = clock();
    const rl = createRateLimiter({ limit: 1, windowMs: 1000, now: c.now });
    rl.hit("a");
    c.advance(1500);
    expect(rl.peek("a").allowed).toBe(true);
  });
  it("bounds memory: drops expired keys first, then the oldest", () => {
    const c = clock();
    const rl = createRateLimiter({ limit: 1, windowMs: 1000, maxKeys: 2, now: c.now });
    rl.hit("a");
    c.advance(1500);
    rl.hit("b");
    rl.hit("c"); // full: "a" expired and is purged
    expect(rl.size()).toBe(2);
    rl.hit("d"); // full, none expired: oldest ("b") goes
    expect(rl.size()).toBe(2);
    expect(rl.peek("b").allowed).toBe(true); // forgotten
    expect(rl.peek("c").allowed).toBe(false);
    expect(rl.peek("d").allowed).toBe(false);
  });
  it("refuses bad settings", () => {
    expect(() => createRateLimiter({ limit: 0, windowMs: 1000 })).toThrow();
    expect(() => createRateLimiter({ limit: 1.5, windowMs: 1000 })).toThrow();
    expect(() => createRateLimiter({ limit: 1, windowMs: 0 })).toThrow();
  });
  it("works with the real clock", () => {
    const rl = createRateLimiter({ limit: 1, windowMs: 60_000 });
    expect(rl.hit("x").allowed).toBe(true);
    expect(rl.hit("x").allowed).toBe(false);
  });
});
