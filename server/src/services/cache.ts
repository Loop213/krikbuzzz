/**
 * Lightweight in-memory TTL cache with single-flight request coalescing.
 * When 100 concurrent requests hit a cold cache key simultaneously,
 * only ONE database query runs and all 100 callers share its result.
 */

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

class MemoryCache {
  private store = new Map<string, CacheEntry<unknown>>();
  private inflight = new Map<string, Promise<unknown>>();

  get<T>(key: string): T | undefined {
    const entry = this.store.get(key);
    if (!entry) return undefined;
    if (entry.expiresAt <= Date.now()) {
      this.store.delete(key);
      return undefined;
    }
    return entry.value as T;
  }

  set<T>(key: string, value: T, ttlMs: number): void {
    this.store.set(key, { value, expiresAt: Date.now() + ttlMs });
    // Keep memory strictly bounded on 512 MB containers
    if (this.store.size > 500) {
      const now = Date.now();
      for (const [k, v] of this.store.entries()) {
        if (v.expiresAt <= now) this.store.delete(k);
      }
      if (this.store.size > 500) {
        const firstKey = this.store.keys().next().value;
        if (firstKey) this.store.delete(firstKey);
      }
    }
  }

  del(key: string): void {
    this.store.delete(key);
  }

  delPrefix(prefix: string): void {
    for (const k of this.store.keys()) {
      if (k.startsWith(prefix)) this.store.delete(k);
    }
  }

  clear(): void {
    this.store.clear();
    this.inflight.clear();
  }

  async getOrSet<T>(key: string, ttlMs: number, loader: () => Promise<T>): Promise<T> {
    const hit = this.get<T>(key);
    if (hit !== undefined) return hit;

    const pending = this.inflight.get(key) as Promise<T> | undefined;
    if (pending) return pending;

    const promise = loader()
      .then((value) => {
        this.set(key, value, ttlMs);
        return value;
      })
      .finally(() => {
        this.inflight.delete(key);
      });

    this.inflight.set(key, promise);
    return promise;
  }
}

export const apiCache = new MemoryCache();

export function invalidateMatchCache(matchId: string): void {
  apiCache.del('matches:list');
  apiCache.delPrefix(`match:${matchId}:`);
}

export function invalidateChatCache(matchId: string): void {
  apiCache.delPrefix(`match:${matchId}:chat`);
  apiCache.del(`match:${matchId}:detail`);
}

export function invalidateLeaderboardCache(matchId: string): void {
  apiCache.del(`match:${matchId}:leaderboard`);
}
