export interface RateLimitResult {
  ok: boolean;
  retryAfter: number;
  current: number;
}

interface WindowRecord {
  timestamps: number[];
}

/**
 * In-memory sliding window rate limiter.
 * Keeps timestamps of recent hits per key.
 * Completely independent of MongoDB to enforce the single-collection constraint.
 */
class MemoryRateLimiter {
  private store: Map<string, WindowRecord> = new Map();
  private cleanupTimer: NodeJS.Timeout | null = null;

  constructor() {
    // Periodically prune stale entries every 60 seconds
    if (typeof setInterval !== "undefined") {
      this.cleanupTimer = setInterval(() => this.prune(), 60_000);
      if (this.cleanupTimer.unref) {
        this.cleanupTimer.unref();
      }
    }
  }

  public hit(key: string, limit: number, windowSeconds: number): RateLimitResult {
    const now = Date.now();
    const windowMs = windowSeconds * 1000;
    const threshold = now - windowMs;

    let record = this.store.get(key);
    if (!record) {
      record = { timestamps: [] };
      this.store.set(key, record);
    }

    // Filter out timestamps outside the current window
    record.timestamps = record.timestamps.filter((ts) => ts > threshold);

    if (record.timestamps.length >= limit) {
      const oldestInWindow = record.timestamps[0];
      const retryAfter = Math.max(1, Math.ceil((oldestInWindow + windowMs - now) / 1000));
      return {
        ok: false,
        retryAfter,
        current: record.timestamps.length,
      };
    }

    record.timestamps.push(now);
    return {
      ok: true,
      retryAfter: 0,
      current: record.timestamps.length,
    };
  }

  public reset(key: string): void {
    this.store.delete(key);
  }

  private prune(): void {
    const now = Date.now();
    for (const [key, record] of this.store.entries()) {
      // If all timestamps are older than 15 minutes, remove key
      if (record.timestamps.length === 0 || record.timestamps[record.timestamps.length - 1] < now - 900_000) {
        this.store.delete(key);
      }
    }
  }
}

const g = globalThis as unknown as {
  _osaRateLimiter?: MemoryRateLimiter;
};

export const rateLimiter = (g._osaRateLimiter ??= new MemoryRateLimiter());

export function hit(key: string, limit: number, windowSeconds: number): RateLimitResult {
  return rateLimiter.hit(key, limit, windowSeconds);
}
