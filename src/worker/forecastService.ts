// forecastService.ts
// Worker-side forecast orchestration. Mirrors the Lambda path:
//   whole-response cache (edge)  ->  per-location cache (edge)  ->  Visual Crossing
// (Lambda uses S3 for the first layer and NodeCache for the second.)

import { Env } from './env';
import { regionHash } from './regions';
import { createEdgeResponseCache, EdgeResponseCache } from './edgeCache';
import { createVisualCrossingClient } from '../api/weather/visualCrossingClient';
import {
  buildForecastForAllRegions,
  ForecastFetcher
} from '../api/weather/forecastAssembler';
import { getOrBuildForecastResponse } from '../services/cache/responseCache';
import { ForecastResponse } from '../interfaces/forecast/ForecastResponse';
import { CachedForecast } from '../interfaces/cache/CachedForecast';
import Forecast from '../interfaces/forecast/Forecast';
import { Location } from '../interfaces/geo/Location';

export const ALL_REGIONS_KEY = 'forecasts-real';
// Visual Crossing returns 429 at 6 concurrent requests; 3 is safe
const FETCH_CONCURRENCY = 3;
// The hourly payload is large; Lambda's 1s timeout drops locations on cold builds
const UPSTREAM_TIMEOUT_MS = 5_000;
export const locationKey = (location: Location) =>
  `forecast:real:${location.name}`;
const TOTAL_LOCATIONS = Object.values(regionHash).reduce(
  (n, region) => n + region.locations.length,
  0
);

export interface LocationForecastResult {
  forecast: Forecast | null;
  cached: boolean;
  expiresAt?: number;
}

export interface ForecastService {
  ttlHours: number;
  cache: EdgeResponseCache;
  getAllRegions(): Promise<ForecastResponse>;
  getLocationForecast(location: Location): Promise<LocationForecastResult>;
}

export function createForecastService(
  env: Env,
  origin: string,
  waitUntil: (promise: Promise<unknown>) => void
): ForecastService {
  const ttlHours = parseInt(env.CACHE_TTL_HOURS || '3', 10);
  const cache = createEdgeResponseCache({
    origin,
    version: env.CACHE_VERSION || 'v1',
    waitUntil
  });
  const client = createVisualCrossingClient({
    apiKey: env.VC_API_KEY ?? '',
    timeoutMs: UPSTREAM_TIMEOUT_MS
  });

  async function getLocationForecast(
    location: Location
  ): Promise<LocationForecastResult> {
    const key = locationKey(location);
    const hit = await cache.get<CachedForecast>(key);
    if (hit) {
      return { forecast: hit.forecast, cached: true, expiresAt: hit.expiresAt };
    }

    const forecast = await client.getForecast(location);
    if (!forecast) {
      return { forecast: null, cached: false };
    }

    const cachedAt = Date.now();
    const expiresAt = cachedAt + ttlHours * 3600 * 1000;
    await cache.set<CachedForecast>(
      key,
      { forecast, cachedAt, expiresAt },
      ttlHours
    );
    return { forecast, cached: false, expiresAt };
  }

  const fetcher: ForecastFetcher = async (location) =>
    (await getLocationForecast(location)).forecast;

  return {
    ttlHours,
    cache,
    getAllRegions: () =>
      getOrBuildForecastResponse(
        cache,
        ALL_REGIONS_KEY,
        ttlHours,
        () =>
          buildForecastForAllRegions(regionHash, fetcher, FETCH_CONCURRENCY),
        // Only cache complete responses; failed locations are retried on the
        // next request (successful ones come from the per-location cache)
        (response) => response.locations.allIds.length === TOTAL_LOCATIONS
      ),
    getLocationForecast
  };
}
