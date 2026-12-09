// responseCache.ts
// Contract for the forecast cache. Implemented by the Cloudflare edge cache
// (src/worker/edgeCache.ts); kept runtime-agnostic so the shared core does not
// depend on Workers APIs.

export interface ResponseCache {
  get<T>(key: string): Promise<T | null>;
  set<T>(key: string, data: T, ttlHours: number): Promise<void>;
}
