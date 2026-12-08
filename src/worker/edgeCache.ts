// edgeCache.ts
// ResponseCache backed by Cloudflare's edge cache (Cache API, caches.default).
//
// Notes:
// - The cache is per data center and entries may be evicted early.
// - It is a no-op on *.workers.dev; a custom domain is required.
// - `version` is part of every key: bumping CACHE_VERSION invalidates all
//   entries globally (cache.delete only affects the local data center).

import { ResponseCache } from '../services/cache/responseCache';

export interface EdgeCacheOptions {
  /** Origin of the incoming request, e.g. https://api.example.com */
  origin: string;
  version: string;
  /** ctx.waitUntil, so cache writes don't delay the response */
  waitUntil: (promise: Promise<unknown>) => void;
  cache?: Cache;
}

export interface EdgeResponseCache extends ResponseCache {
  delete(key: string): Promise<boolean>;
  /**
   * The stored Response as is (no JSON parsing), so a large body can be
   * streamed straight to the client.
   */
  getRaw(key: string): Promise<Response | null>;
  /** Stores an already-serialized body with extra headers. */
  setRaw(
    key: string,
    body: string,
    ttlHours: number,
    headers?: Record<string, string>
  ): void;
}

export function createEdgeResponseCache(
  options: EdgeCacheOptions
): EdgeResponseCache {
  const { origin, version, waitUntil } = options;
  const cache = options.cache ?? caches.default;

  const keyFor = (key: string) =>
    new Request(
      `${origin}/__cache/${encodeURIComponent(version)}/${encodeURIComponent(key)}`
    );

  function setRaw(
    key: string,
    body: string,
    ttlHours: number,
    headers: Record<string, string> = {}
  ): void {
    const response = new Response(body, {
      headers: {
        ...headers,
        'Content-Type': 'application/json',
        'Cache-Control': `public, max-age=${Math.round(ttlHours * 3600)}`
      }
    });
    waitUntil(
      cache
        .put(keyFor(key), response)
        .catch((error) =>
          console.error(`Edge cache write error for ${key}:`, error)
        )
    );
  }

  return {
    async get<T>(key: string): Promise<T | null> {
      try {
        const hit = await cache.match(keyFor(key));
        if (!hit) {
          console.log(`Edge cache miss: ${key}`);
          return null;
        }
        console.log(`Edge cache hit: ${key}`);
        return (await hit.json()) as T;
      } catch (error) {
        console.error(`Edge cache read error for ${key}:`, error);
        return null;
      }
    },

    async set<T>(key: string, data: T, ttlHours: number): Promise<void> {
      setRaw(key, JSON.stringify(data), ttlHours);
    },

    async getRaw(key: string): Promise<Response | null> {
      try {
        const hit = await cache.match(keyFor(key));
        console.log(`Edge cache ${hit ? 'hit' : 'miss'}: ${key}`);
        return hit ?? null;
      } catch (error) {
        console.error(`Edge cache read error for ${key}:`, error);
        return null;
      }
    },

    setRaw,

    delete(key: string): Promise<boolean> {
      return cache.delete(keyFor(key));
    }
  };
}
