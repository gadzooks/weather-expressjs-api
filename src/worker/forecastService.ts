// forecastService.ts
// Worker-side forecast orchestration.
//
// Full build (/forecasts/real):
//   serialized response body (edge)  ->  one partial-build entry (edge)  ->  Visual Crossing
// Single location (/location/:name/real, /hourly/real):
//   per-location entry (edge)  ->  Visual Crossing
//
// The full build does NOT use the per-location entries: on Workers Free each
// Cache API call counts toward the 50-subrequest limit, and a read + write per
// location (32 x 3 incl. the fetch) exceeded it. Worst case now:
//   1 whole read + 1 partial read + 32 fetches + 1 write = 35.
//
// The whole response is cached as the final serialized body, with its first
// forecast date in a header: a warm hit streams the stored body to the client
// without parsing or re-serializing it (~5 MB; this kept CPU time far above
// the Workers Free 10 ms budget).

import { Env } from './env';
import { regionHash } from './regions';
import { createEdgeResponseCache, EdgeResponseCache } from './edgeCache';
import { createVisualCrossingClient } from '../api/weather/visualCrossingClient';
import {
  buildForecastForAllRegions,
  ForecastFetcher,
  isFirstDateCurrent
} from '../api/weather/forecastAssembler';
import { serializeWithoutNulls } from '../utils/response/jsonSerializer';
import { ForecastResponse } from '../interfaces/forecast/ForecastResponse';
import { CachedForecast } from '../interfaces/cache/CachedForecast';
import Forecast from '../interfaces/forecast/Forecast';
import { Location } from '../interfaces/geo/Location';

// (was 'forecasts-real', which held a parsed ForecastResponse)
export const ALL_REGIONS_KEY = 'forecasts-real-body';
const FIRST_DATE_HEADER = 'X-Forecast-First-Date';
// Visual Crossing dates are local to each location; all of ours are in
// Washington. Comparing with the UTC date made every cached response "stale"
// from ~4 pm Pacific to midnight (see M3 follow-up 1).
export const FORECAST_TIME_ZONE = 'America/Los_Angeles';
/** Locations fetched by an incomplete full build, reused by the next one */
export const PARTIAL_BUILD_KEY = 'forecasts-real-partial';
type PartialBuild = Record<string, CachedForecast>;
// Visual Crossing returns 429 at 6 concurrent requests; 3 is safe
const FETCH_CONCURRENCY = 3;
// The hourly payload is large; a 1 s timeout dropped locations on cold builds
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
  /** `{"data": ForecastResponse}` serialized without nulls, ready to send */
  getAllRegionsBody(): Promise<ReadableStream | string>;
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

  // Full build: serve still-valid locations from the last incomplete build,
  // fetch the rest. Stores the partial entry only if the result is incomplete
  // (a complete result is stored as the whole response instead).
  async function buildAllRegions(): Promise<ForecastResponse> {
    const previous = new Map(
      Object.entries((await cache.get<PartialBuild>(PARTIAL_BUILD_KEY)) ?? {})
    );
    const now = Date.now();
    const expiresAt = now + ttlHours * 3600 * 1000;
    const built = new Map<string, CachedForecast>();

    const fetcher: ForecastFetcher = async (location) => {
      const reuse = previous.get(location.name);
      if (reuse && reuse.expiresAt > now) {
        built.set(location.name, reuse);
        return reuse.forecast;
      }
      const forecast = await client.getForecast(location);
      if (forecast) {
        built.set(location.name, { forecast, cachedAt: now, expiresAt });
      }
      return forecast;
    };

    const response = await buildForecastForAllRegions(
      regionHash,
      fetcher,
      FETCH_CONCURRENCY
    );
    // Some locations may come from an earlier partial build: report the
    // oldest, so the app never shows the data as fresher than it is
    if (built.size > 0) {
      response.fetchedAt = Math.min(
        ...[...built.values()].map((entry) => entry.cachedAt)
      );
    }
    if (built.size > 0 && built.size < TOTAL_LOCATIONS) {
      await cache.set<PartialBuild>(
        PARTIAL_BUILD_KEY,
        Object.fromEntries(built),
        ttlHours
      );
    }
    return response;
  }

  async function getAllRegionsBody(): Promise<ReadableStream | string> {
    const hit = await cache.getRaw(ALL_REGIONS_KEY);
    if (
      hit?.body &&
      isFirstDateCurrent(hit.headers.get(FIRST_DATE_HEADER), FORECAST_TIME_ZONE)
    ) {
      return hit.body;
    }
    // Drain a stale or unusable hit so the runtime doesn't hold its body
    await hit?.body?.cancel();

    const response = await buildAllRegions();
    const body = serializeWithoutNulls({ data: response });
    // Only cache complete responses; failed locations are retried on the
    // next request (the rest come from the partial-build entry)
    if (response.locations.allIds.length === TOTAL_LOCATIONS) {
      cache.setRaw(ALL_REGIONS_KEY, body, ttlHours, {
        [FIRST_DATE_HEADER]: response.dates[0] ?? ''
      });
    } else {
      console.warn(
        `Not caching incomplete response: ${response.locations.allIds.length}/${TOTAL_LOCATIONS} locations`
      );
    }
    return body;
  }

  return {
    ttlHours,
    cache,
    getAllRegionsBody,
    getLocationForecast
  };
}
