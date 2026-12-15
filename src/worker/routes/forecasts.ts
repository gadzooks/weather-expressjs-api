// Forecast routes: /forecasts/real, /forecasts/hourly/real, the per-location
// variants and /forecasts/point/real (arbitrary coordinates). There are no mock
// routes (mock data is not bundled).

import { Context, Hono } from 'hono';
import { Env } from '../env';
import { regionHash } from '../regions';
import {
  ALL_REGIONS_KEY,
  createForecastService,
  locationKey,
  PARTIAL_BUILD_KEY
} from '../forecastService';
import { buildHourlyResponse } from '../../api/weather/forecastAssembler';
import {
  findLocationByName,
  findRegionForLocation
} from '../../utils/forecast/locationLookup';
import {
  locationNotFound,
  validateHourlyRequest,
  validatePointRequest
} from '../../utils/forecast/requestValidation';
import { serializeWithoutNulls } from '../../utils/response/jsonSerializer';
import { LocationForecastResponse } from '../../interfaces/forecast/LocationForecastResponse';
import { PointForecastResponse } from '../../interfaces/forecast/PointForecastResponse';

type AppContext = Context<{ Bindings: Env }>;

const forecasts = new Hono<{ Bindings: Env }>();

const service = (c: AppContext) =>
  createForecastService(c.env, new URL(c.req.url).origin, (p) =>
    c.executionCtx.waitUntil(p)
  );

// Response headers for forecast JSON (private: see below)
const RESPONSE_HEADERS = {
  // private: responses need a session token, so shared caches must not reuse
  // them for other clients (the browser may still cache them)
  'Cache-Control': 'private, max-age=3600',
  'Content-Type': 'application/json',
  Vary: 'Accept-Encoding'
};

function sendData(c: AppContext, data: unknown) {
  return sendBody(c, serializeWithoutNulls({ data }));
}

function sendBody(c: AppContext, body: ReadableStream | string) {
  return c.body(body, 200, RESPONSE_HEADERS);
}

function serverError(c: AppContext, route: string, err: unknown) {
  console.error(`Error in ${route}:`, err);
  return c.json(
    {
      error: 'Internal server error',
      message: err instanceof Error ? err.message : String(err)
    },
    500
  );
}

forecasts.get('/real', async (c) => {
  try {
    return sendBody(c, await service(c).getAllRegionsBody());
  } catch (err) {
    return serverError(c, '/forecasts/real', err);
  }
});

forecasts.get('/hourly/real', async (c) => {
  try {
    const validated = validateHourlyRequest(
      regionHash,
      c.req.query(),
      '/forecasts/hourly/real'
    );
    if (!validated.ok) {
      return c.json(validated.body, validated.status);
    }
    const { location, startDate, endDate } = validated;

    const { forecast } = await service(c).getLocationForecast(location);
    if (!forecast) {
      throw new Error(
        `Failed to fetch forecast for location: ${location.name}`
      );
    }

    return sendData(
      c,
      buildHourlyResponse(forecast, location, { startDate, endDate })
    );
  } catch (err) {
    return serverError(c, '/forecasts/hourly/real', err);
  }
});

forecasts.get('/location/:locationName/real', async (c) => {
  try {
    const locationName = c.req.param('locationName');
    const location = findLocationByName(regionHash, locationName);
    if (!location) {
      const notFound = locationNotFound(regionHash, locationName);
      return c.json(notFound.body, notFound.status);
    }

    const region = findRegionForLocation(regionHash, locationName);
    if (!region) {
      return c.json(
        {
          error: 'Internal server error',
          message: `Could not find region for location: ${locationName}`
        },
        500
      );
    }

    const { forecast, cached, expiresAt } =
      await service(c).getLocationForecast(location);
    if (!forecast) {
      throw new Error(
        `Failed to fetch forecast for location: ${location.name}`
      );
    }

    const result: LocationForecastResponse = {
      location,
      forecast: forecast.days,
      alerts: forecast.alerts || [],
      region,
      metadata: { cached, endpoint: 'real', expiresAt }
    };
    return sendData(c, result);
  } catch (err) {
    return serverError(c, '/forecasts/location/:locationName/real', err);
  }
});

// Forecast for arbitrary coordinates (the frontend's "current location").
// Coordinates are rounded to 2 decimals before use, so nearby points share the
// per-location edge-cache entry; the raw values are never logged. Point
// entries are not removed by /clear (they expire by TTL).
forecasts.get('/point/real', async (c) => {
  try {
    const validated = validatePointRequest(
      c.req.query(),
      '/forecasts/point/real'
    );
    if (!validated.ok) {
      return c.json(validated.body, validated.status);
    }
    const { location, includeHours } = validated;

    const { forecast, cached, expiresAt } =
      await service(c).getLocationForecast(location);
    if (!forecast) {
      throw new Error(
        `Failed to fetch forecast for location: ${location.name}`
      );
    }

    const result: PointForecastResponse = {
      location,
      forecast: includeHours
        ? forecast.days
        : forecast.days.map((day) => ({ ...day, hours: undefined })),
      alerts: forecast.alerts || [],
      metadata: {
        cached,
        endpoint: 'real',
        expiresAt,
        timezone: forecast.timezone,
        tzoffset: forecast.tzoffset
      }
    };
    return sendData(c, result);
  } catch (err) {
    return serverError(c, '/forecasts/point/real', err);
  }
});

// Clears edge-cache entries in THIS data center only. To invalidate globally,
// bump CACHE_VERSION in wrangler.toml and redeploy.
forecasts.post('/clear', async (c) => {
  try {
    const { cache } = service(c);
    const keys = [
      ALL_REGIONS_KEY,
      PARTIAL_BUILD_KEY,
      ...Object.values(regionHash).flatMap((r) => r.locations.map(locationKey))
    ];
    const results = await Promise.all(keys.map((k) => cache.delete(k)));
    const keysCleared = results.filter(Boolean).length;

    return c.json({
      success: true,
      message: 'Edge cache cleared in the local data center.',
      stats: {
        keysCleared,
        endpoint: 'real',
        timestamp: new Date().toISOString()
      },
      note: 'Other data centers keep their entries until TTL. Bump CACHE_VERSION to invalidate globally.'
    });
  } catch (err) {
    console.error('POST /clear error:', err);
    return c.json(
      {
        success: false,
        message: 'Failed to clear cache',
        error: err instanceof Error ? err.message : String(err)
      },
      500
    );
  }
});

export default forecasts;
