interface Entry<T> {
  value: T;
  fetchedAt: number;
}

export interface CacheResult<T> {
  value: T;
  fetchedAt: number;
  stale: boolean;
}

/**
 * In-memory TTL cache with stale-while-error: when the loader fails, the last known
 * value is served. Concurrent misses for the same key share one load.
 */
export class TtlCache<T> {
  private entries = new Map<string, Entry<T>>();
  private inflight = new Map<string, Promise<Entry<T>>>();
  private failedAt = new Map<string, number>();

  constructor(
    private readonly ttlMs: number,
    private readonly maxEntries = 500,
    private readonly now: () => number = Date.now,
    /** After a failed refresh, serve stale data without retrying for this long. */
    private readonly retryBackoffMs = 30_000,
  ) {}

  async get(key: string, loader: () => Promise<T>): Promise<CacheResult<T>> {
    const hit = this.entries.get(key);
    if (hit && this.now() - hit.fetchedAt < this.ttlMs) return { ...hit, stale: false };
    const failed = this.failedAt.get(key);
    if (hit && failed !== undefined && this.now() - failed < this.retryBackoffMs) return { ...hit, stale: true };

    let p = this.inflight.get(key);
    if (!p) {
      p = loader()
        .then((value) => {
          const e = { value, fetchedAt: this.now() };
          this.set(key, e);
          this.failedAt.delete(key);
          return e;
        })
        .finally(() => this.inflight.delete(key));
      this.inflight.set(key, p);
    }
    try {
      return { ...(await p), stale: false };
    } catch (err) {
      this.failedAt.set(key, this.now());
      if (this.failedAt.size > this.maxEntries) this.failedAt.delete(this.failedAt.keys().next().value as string);
      if (hit) return { ...hit, stale: true };
      throw err;
    }
  }

  private set(key: string, e: Entry<T>): void {
    this.entries.delete(key);
    this.entries.set(key, e);
    // Bounded size: evict oldest insertions.
    while (this.entries.size > this.maxEntries) {
      const oldest = this.entries.keys().next().value as string;
      this.entries.delete(oldest);
    }
  }
}
