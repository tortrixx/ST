/**
 * Best-effort in-memory, per-isolate sliding-window rate limiter. Cloudflare Workers isolates are
 * ephemeral and not shared, so this only slows down brute-force / abuse from a single client and is
 * deliberately generous. Thresholds are configurable via constants so tests stay deterministic.
 */
export interface RateLimitRule {
  limit: number;
  windowMs: number;
}

// Generous thresholds: enough headroom for normal usage and test suites, still enough to blunt
// password brute-forcing and notification flooding from a single client.
export const LOGIN_RATE_LIMIT: RateLimitRule = { limit: 60, windowMs: 5 * 60_000 };
export const SETUP_RATE_LIMIT: RateLimitRule = { limit: 20, windowMs: 5 * 60_000 };
export const NOTIFY_RATE_LIMIT: RateLimitRule = { limit: 120, windowMs: 60_000 };

const MAX_TRACKED_KEYS = 5_000;
const buckets = new Map<string, number[]>();

function pruneBuckets(nowMs: number): void {
  for (const [key, timestamps] of buckets) {
    const newest = timestamps[timestamps.length - 1];
    if (newest === undefined || newest <= nowMs - 10 * 60_000) {
      buckets.delete(key);
    }
  }
  if (buckets.size > MAX_TRACKED_KEYS) {
    buckets.clear();
  }
}

export function checkRateLimit(
  key: string,
  rule: RateLimitRule,
  nowMs = Date.now(),
): { allowed: boolean; retryAfterSeconds: number; remaining: number } {
  let timestamps = buckets.get(key);
  if (!timestamps) {
    if (buckets.size >= MAX_TRACKED_KEYS) pruneBuckets(nowMs);
    timestamps = [];
    buckets.set(key, timestamps);
  }
  const cutoff = nowMs - rule.windowMs;
  while (timestamps.length > 0 && timestamps[0] <= cutoff) {
    timestamps.shift();
  }
  if (timestamps.length >= rule.limit) {
    const retryMs = timestamps[0] + rule.windowMs - nowMs;
    return {
      allowed: false,
      retryAfterSeconds: Math.max(1, Math.ceil(retryMs / 1000)),
      remaining: 0,
    };
  }
  timestamps.push(nowMs);
  return { allowed: true, retryAfterSeconds: 0, remaining: rule.limit - timestamps.length };
}

export function resetRateLimitsForTests(): void {
  buckets.clear();
}
