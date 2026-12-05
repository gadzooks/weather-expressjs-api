// responseCache.ts
// Runtime-agnostic contract for the whole-response forecast cache.
// Implementations: S3 (Lambda, s3CacheService.ts) and the Cloudflare edge
// cache (Worker).

import { ForecastResponse } from '../../interfaces/forecast/ForecastResponse';
import { isForecastCurrent } from '../../api/weather/forecastAssembler';

export interface ResponseCache {
  get<T>(key: string): Promise<T | null>;
  set<T>(key: string, data: T, ttlHours: number): Promise<void>;
}

/**
 * Returns the cached ForecastResponse for `key` if present and current
 * (starts from today); otherwise builds a fresh one and stores it.
 */
export async function getOrBuildForecastResponse(
  cache: ResponseCache,
  key: string,
  ttlHours: number,
  build: () => Promise<ForecastResponse>
): Promise<ForecastResponse> {
  const cached = await cache.get<ForecastResponse>(key);

  // Treat cache as miss if dates are stale (don't start from today)
  if (cached && isForecastCurrent(cached)) {
    return cached;
  }

  const fresh = await build();
  await cache.set(key, fresh, ttlHours);
  return fresh;
}
