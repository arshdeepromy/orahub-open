// In-memory fixed-window limiter, keyed by string (product key id, IP, customer ref, ...).
// One server process owns it; a restart resets the counters, which is fine for abuse limits.

export interface RateLimiterOptions {
  /** Requests allowed per window per key. */
  limit: number;
  windowMs: number;
  /** Most keys kept in memory. When full, expired keys go first, then the oldest. Default 10 000. */
  maxKeys?: number;
  now?: () => number;
}

export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  /** When the key may try again (only when not allowed), in ms from now. */
  retryAfterMs: number;
}

export interface RateLimiter {
  /** Counts one request for the key and says if it is allowed. */
  hit(key: string): RateLimitResult;
  /** Looks without counting. */
  peek(key: string): RateLimitResult;
  reset(key: string): void;
  /** Number of keys held (for tests and metrics). */
  size(): number;
}

interface Entry {
  count: number;
  resetAt: number;
}

export function createRateLimiter(options: RateLimiterOptions): RateLimiter {
  const { limit, windowMs } = options;
  if (!Number.isInteger(limit) || limit < 1) throw new Error("limit must be a whole number of at least 1");
  if (!(windowMs > 0)) throw new Error("windowMs must be more than 0");
  const maxKeys = options.maxKeys ?? 10_000;
  const now = options.now ?? Date.now;
  // A Map keeps insertion order, so the first key is the oldest.
  const entries = new Map<string, Entry>();

  function purgeExpired(t: number): void {
    for (const [key, entry] of entries) {
      if (entry.resetAt <= t) entries.delete(key);
    }
  }

  function result(entry: Entry | undefined, t: number): RateLimitResult {
    if (!entry || entry.resetAt <= t) return { allowed: true, remaining: limit, retryAfterMs: 0 };
    const remaining = Math.max(0, limit - entry.count);
    return {
      allowed: entry.count < limit,
      remaining,
      retryAfterMs: entry.count < limit ? 0 : entry.resetAt - t,
    };
  }

  return {
    hit(key) {
      const t = now();
      let entry = entries.get(key);
      if (!entry || entry.resetAt <= t) {
        if (!entry && entries.size >= maxKeys) {
          purgeExpired(t);
          if (entries.size >= maxKeys) {
            const oldest = entries.keys().next().value;
            if (oldest !== undefined) entries.delete(oldest);
          }
        }
        entries.delete(key);
        entry = { count: 0, resetAt: t + windowMs };
        entries.set(key, entry);
      }
      if (entry.count >= limit) return { allowed: false, remaining: 0, retryAfterMs: entry.resetAt - t };
      entry.count += 1;
      return { allowed: true, remaining: limit - entry.count, retryAfterMs: 0 };
    },
    peek(key) {
      return result(entries.get(key), now());
    },
    reset(key) {
      entries.delete(key);
    },
    size() {
      return entries.size;
    },
  };
}
