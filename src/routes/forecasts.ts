// forecasts.ts

import { Router } from 'express';
import { mockVisualCrossingForecast } from '../api/mock/mock_vc_service';
import { VisualCrossingApi } from '../api/weather/visual_crossing';
import {
  getForecastForAllRegions,
  getHourlyForecastForLocation,
  getForecastForLocation
} from '../api/weather/weather_service';
import { RegionHash } from '../interfaces/geo/Region';
import { loadRegions } from '../utils/forecast/configParser';
import {
  findLocationByName,
  findRegionForLocation
} from '../utils/forecast/locationLookup';
import {
  locationNotFound,
  validateHourlyRequest
} from '../utils/forecast/requestValidation';
import * as forecastCacheService from '../utils/cache/forecastCacheService';
import * as s3CacheService from '../services/s3CacheService';
import { getOrBuildForecastResponse } from '../services/cache/responseCache';
import { HourlyForecastResponse } from '../interfaces/forecast/HourlyForecastResponse';
import { LocationForecastResponse } from '../interfaces/forecast/LocationForecastResponse';
import { serializeWithoutNulls } from '../utils/response/jsonSerializer';
const router = Router();

const regionHash: RegionHash = loadRegions();

// FIXME: add tests for these endpoints!

router.get('/mock', async function (req, res) {
  try {
    // S3 cache (persistent, survives Lambda restarts); on miss or stale,
    // fetch from API (uses in-memory cache per location)
    const result = await getOrBuildForecastResponse(
      s3CacheService.s3ResponseCache,
      'forecasts-mock',
      parseInt(process.env.CACHE_TTL_HOURS || '3'),
      () =>
        getForecastForAllRegions(regionHash, mockVisualCrossingForecast, 'mock')
    );

    res.set({
      'Cache-Control': 'public, max-age=3600, s-maxage=3600',
      'Content-Type': 'application/json',
      Vary: 'Accept-Encoding'
    });
    res.status(200).send(serializeWithoutNulls({ data: result }));
  } catch (err) {
    console.error('Error in /forecasts/mock:', err);
    res.status(500).json({
      error: 'Internal server error',
      message: err instanceof Error ? err.message : String(err)
    });
  }
});

router.get('/real', async function (req, res) {
  try {
    // S3 cache (persistent, survives Lambda restarts); on miss or stale,
    // fetch from API (uses in-memory cache per location)
    const result = await getOrBuildForecastResponse(
      s3CacheService.s3ResponseCache,
      'forecasts-real',
      parseInt(process.env.CACHE_TTL_HOURS || '3'),
      () =>
        getForecastForAllRegions(
          regionHash,
          VisualCrossingApi.getForecast,
          'real'
        )
    );

    res.set({
      'Cache-Control': 'public, max-age=3600, s-maxage=3600',
      'Content-Type': 'application/json',
      Vary: 'Accept-Encoding'
    });
    res.status(200).send(serializeWithoutNulls({ data: result }));
  } catch (err) {
    console.error('Error in /forecasts/real:', err);
    res.status(500).json({
      error: 'Internal server error',
      message: err instanceof Error ? err.message : String(err)
    });
  }
});

// Cache invalidation endpoint (POST)
router.post('/clear', function (req, res) {
  try {
    const endpoint = req.body?.endpoint as string | undefined;
    let keysCleared: number;
    let message: string;

    if (endpoint) {
      keysCleared = forecastCacheService.clearByEndpoint(endpoint);
      message = `In-memory cache cleared for endpoint: ${endpoint}. Note: S3 cache entries will expire based on TTL.`;
    } else {
      const stats = forecastCacheService.clearAll();
      keysCleared = stats.keys;
      message =
        'All in-memory caches cleared. Note: S3 cache entries will expire based on TTL.';
    }

    res.status(200).json({
      success: true,
      message,
      stats: {
        keysCleared,
        endpoint: endpoint || 'all',
        timestamp: new Date().toISOString()
      },
      note: 'S3 cache is not cleared by this endpoint. Cache entries will auto-expire based on TTL.'
    });
  } catch (err) {
    console.error('POST /clear error:', err);
    res.status(500).json({
      success: false,
      message: 'Failed to clear cache',
      error: err instanceof Error ? err.message : String(err)
    });
  }
});

// GET /hourly/mock - Hourly forecast for a single location (mock data)
router.get('/hourly/mock', async function (req, res) {
  try {
    const validated = validateHourlyRequest(
      regionHash,
      req.query,
      '/forecasts/hourly/mock'
    );
    if (!validated.ok) {
      return res.status(validated.status).json(validated.body);
    }
    const { location, startDate, endDate } = validated;

    const result: HourlyForecastResponse = await getHourlyForecastForLocation(
      location,
      mockVisualCrossingForecast,
      'mock',
      { startDate, endDate }
    );

    // Set cache headers
    res.set({
      'Cache-Control': 'public, max-age=3600, s-maxage=3600',
      'Content-Type': 'application/json',
      Vary: 'Accept-Encoding'
    });

    res.status(200).send(serializeWithoutNulls({ data: result }));
  } catch (err) {
    console.error('Error in /forecasts/hourly/mock:', err);
    res.status(500).json({
      error: 'Internal server error',
      message: err instanceof Error ? err.message : String(err)
    });
  }
});

// GET /hourly/real - Hourly forecast for a single location (real API)
router.get('/hourly/real', async function (req, res) {
  try {
    const validated = validateHourlyRequest(
      regionHash,
      req.query,
      '/forecasts/hourly/real'
    );
    if (!validated.ok) {
      return res.status(validated.status).json(validated.body);
    }
    const { location, startDate, endDate } = validated;

    const result: HourlyForecastResponse = await getHourlyForecastForLocation(
      location,
      VisualCrossingApi.getForecast,
      'real',
      { startDate, endDate }
    );

    // FIXME: make this cache duration configurable and set it to 1 hour for hourly forecasts
    res.set({
      'Cache-Control': 'public, max-age=3600, s-maxage=3600',
      'Content-Type': 'application/json',
      Vary: 'Accept-Encoding'
    });

    res.status(200).send(serializeWithoutNulls({ data: result }));
  } catch (err) {
    console.error('Error in /forecasts/hourly/real:', err);
    res.status(500).json({
      error: 'Internal server error',
      message: err instanceof Error ? err.message : String(err)
    });
  }
});

// GET /location/:locationName/mock - Get mock forecast for a single location
router.get('/location/:locationName/mock', async function (req, res) {
  try {
    const locationName = req.params.locationName;

    // Find location in config
    const location = findLocationByName(regionHash, locationName);
    if (!location) {
      const notFound = locationNotFound(regionHash, locationName);
      return res.status(notFound.status).json(notFound.body);
    }

    // Find region for this location
    const region = findRegionForLocation(regionHash, locationName);

    if (!region) {
      return res.status(500).json({
        error: 'Internal server error',
        message: `Could not find region for location: ${locationName}`
      });
    }

    // Fetch forecast (from cache or API)
    const result: LocationForecastResponse = await getForecastForLocation(
      location,
      region,
      mockVisualCrossingForecast,
      'mock'
    );

    // Set cache headers
    res.set({
      'Cache-Control': 'public, max-age=3600, s-maxage=3600',
      'Content-Type': 'application/json',
      Vary: 'Accept-Encoding'
    });

    res.status(200).send(serializeWithoutNulls({ data: result }));
  } catch (err) {
    console.error('Error in /forecasts/location/:locationName/mock:', err);
    res.status(500).json({
      error: 'Internal server error',
      message: err instanceof Error ? err.message : String(err)
    });
  }
});

// GET /location/:locationName/real - Get real forecast for a single location
router.get('/location/:locationName/real', async function (req, res) {
  try {
    const locationName = req.params.locationName;

    // Find location in config
    const location = findLocationByName(regionHash, locationName);
    if (!location) {
      const notFound = locationNotFound(regionHash, locationName);
      return res.status(notFound.status).json(notFound.body);
    }

    // Find region for this location
    const region = findRegionForLocation(regionHash, locationName);

    if (!region) {
      return res.status(500).json({
        error: 'Internal server error',
        message: `Could not find region for location: ${locationName}`
      });
    }

    // Fetch forecast (from cache or API)
    const result: LocationForecastResponse = await getForecastForLocation(
      location,
      region,
      VisualCrossingApi.getForecast,
      'real'
    );

    // Set cache headers
    res.set({
      'Cache-Control': 'public, max-age=3600, s-maxage=3600',
      'Content-Type': 'application/json',
      Vary: 'Accept-Encoding'
    });

    res.status(200).send(serializeWithoutNulls({ data: result }));
  } catch (err) {
    console.error('Error in /forecasts/location/:locationName/real:', err);
    res.status(500).json({
      error: 'Internal server error',
      message: err instanceof Error ? err.message : String(err)
    });
  }
});

export default router;
