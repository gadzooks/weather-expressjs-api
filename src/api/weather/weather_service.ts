// weather_service.ts

import Forecast from '../../interfaces/forecast/Forecast';
import { ForecastResponse } from '../../interfaces/forecast/ForecastResponse';
import { Region, RegionHash } from '../../interfaces/geo/Region';
import { Location } from '../../interfaces/geo/Location';
import * as forecastCacheService from '../../utils/cache/forecastCacheService';
import { HourlyForecastResponse } from '../../interfaces/forecast/HourlyForecastResponse';
import { LocationForecastResponse } from '../../interfaces/forecast/LocationForecastResponse';
import { CachedForecast } from '../../interfaces/cache/CachedForecast';
import * as cacheManager from '../../utils/cache/cacheManager';
import { CACHE_TTL_MS } from '../../utils/cache/cacheManager';
import {
  buildForecastForAllRegions,
  buildHourlyResponse,
  ForecastFetcher
} from './forecastAssembler';

// Re-exported for existing callers/tests
export {
  initializeForecastResponse,
  parseResponse,
  isForecastCurrent
} from './forecastAssembler';

export async function getForecastForAllRegions(
  regionHash: RegionHash,
  callback: ForecastFetcher,
  endpoint: string = 'default'
): Promise<ForecastResponse> {
  let cacheHits = 0;
  let cacheMisses = 0;

  // Wrap the API callback with the per-location in-memory cache
  const cachedFetch: ForecastFetcher = async (location) => {
    const cached = forecastCacheService.get(location, endpoint);
    if (cached) {
      cacheHits++;
      return cached;
    }

    // Cache miss - call API
    cacheMisses++;
    const response = await callback(location);

    // Store in cache if successful
    if (response) {
      forecastCacheService.set(location, response, endpoint);
    }
    return response;
  };

  const fcstResponse = await buildForecastForAllRegions(
    regionHash,
    cachedFetch
  );

  // Log cache statistics
  const totalLocations = cacheHits + cacheMisses;
  const hitRate =
    totalLocations > 0
      ? Math.round((cacheHits / totalLocations) * 10000) / 100
      : 0;
  console.log(
    `Cache stats: ${cacheHits} hits, ${cacheMisses} misses (${hitRate}% hit rate)`
  );

  return fcstResponse;
}

// Hourly forecast functions
export async function getHourlyForecastForLocation(
  location: Location,
  callback: ForecastFetcher,
  endpoint: string = 'hourly',
  options?: {
    startDate?: string;
    endDate?: string;
  }
): Promise<HourlyForecastResponse> {
  // Check cache first
  const cached = forecastCacheService.get(location, endpoint);

  let forecast: Forecast | null;

  if (cached) {
    console.log(
      `Cache hit for hourly from daily cache: ${location.name}, endpoint: ${endpoint}`
    );
    forecast = cached;
  } else {
    console.log(
      `Cache miss for hourly, fetching daily: ${location.name}, endpoint: ${endpoint}`
    );
    forecast = await callback(location);

    if (forecast) {
      // Store in daily cache
      forecastCacheService.set(location, forecast, endpoint);
    }
  }

  if (!forecast) {
    throw new Error(`Failed to fetch forecast for location: ${location.name}`);
  }

  return buildHourlyResponse(forecast, location, options);
}

// Get forecast for a single location
export async function getForecastForLocation(
  location: Location,
  region: Region,
  callback: ForecastFetcher,
  endpoint: string = 'real'
): Promise<LocationForecastResponse> {
  // Check cache first
  const cached = forecastCacheService.get(location, endpoint);

  let forecast: Forecast | null;
  let wasCached = false;
  let expiresAt: number | undefined;

  if (cached) {
    console.log(
      `Cache hit for location: ${location.name}, endpoint: ${endpoint}`
    );
    forecast = cached;
    wasCached = true;

    // Get expiration time from cache
    const cacheKey = forecastCacheService.getCacheKey(location, endpoint);
    const cachedData = cacheManager.get<CachedForecast>(cacheKey);
    if (cachedData) {
      expiresAt = cachedData.expiresAt;
    }
  } else {
    console.log(
      `Cache miss for location: ${location.name}, endpoint: ${endpoint}`
    );
    forecast = await callback(location);

    if (forecast) {
      forecastCacheService.set(location, forecast, endpoint);
      // Calculate expiration
      expiresAt = Date.now() + CACHE_TTL_MS;
    }
  }

  if (!forecast) {
    throw new Error(`Failed to fetch forecast for location: ${location.name}`);
  }

  return {
    location,
    forecast: forecast.days,
    alerts: forecast.alerts || [],
    region,
    metadata: {
      cached: wasCached,
      endpoint,
      expiresAt
    }
  };
}
