// requestValidation.ts
// Runtime-agnostic validation for forecast request parameters. Returns either
// the resolved values or an HTTP status + JSON body.

import { RegionHash } from '../../interfaces/geo/Region';
import { Location } from '../../interfaces/geo/Location';
import {
  findLocationByName,
  getAllLocationNames,
  isValidISODate
} from './locationLookup';

export type ValidationError = {
  ok: false;
  status: 400 | 404;
  body: Record<string, unknown>;
};

export type ValidatedHourlyRequest = {
  ok: true;
  location: Location;
  startDate?: string;
  endDate?: string;
};

export function locationNotFound(
  regionHash: RegionHash,
  locationName: string
): ValidationError {
  return {
    ok: false,
    status: 404,
    body: {
      error: 'Location not found',
      message: `Location '${locationName}' does not exist in configuration`,
      availableLocations: getAllLocationNames(regionHash)
    }
  };
}

/**
 * Validates `?location=&startDate=&endDate=` for the hourly endpoints.
 * @param examplePath e.g. '/forecasts/hourly/real', used in the error hint
 */
export function validateHourlyRequest(
  regionHash: RegionHash,
  query: { location?: unknown; startDate?: unknown; endDate?: unknown },
  examplePath: string
): ValidatedHourlyRequest | ValidationError {
  const locationName =
    typeof query.location === 'string' ? query.location : undefined;
  if (!locationName) {
    return {
      ok: false,
      status: 400,
      body: {
        error: 'Missing required parameter: location',
        message: 'Please provide a location name (e.g., ?location=san_juan)',
        example: `${examplePath}?location=san_juan`
      }
    };
  }

  const location = findLocationByName(regionHash, locationName);
  if (!location) {
    return locationNotFound(regionHash, locationName);
  }

  const startDate =
    typeof query.startDate === 'string' ? query.startDate : undefined;
  const endDate = typeof query.endDate === 'string' ? query.endDate : undefined;

  if (startDate && !isValidISODate(startDate)) {
    return {
      ok: false,
      status: 400,
      body: {
        error: 'Invalid startDate format',
        message: 'Date must be in ISO format (YYYY-MM-DD)',
        example: '?startDate=2026-01-11'
      }
    };
  }

  if (endDate && !isValidISODate(endDate)) {
    return {
      ok: false,
      status: 400,
      body: {
        error: 'Invalid endDate format',
        message: 'Date must be in ISO format (YYYY-MM-DD)',
        example: '?endDate=2026-01-13'
      }
    };
  }

  if (startDate && endDate && startDate > endDate) {
    return {
      ok: false,
      status: 400,
      body: {
        error: 'Invalid date range',
        message: 'startDate must be before or equal to endDate'
      }
    };
  }

  return { ok: true, location, startDate, endDate };
}

export type ValidatedPointRequest = {
  ok: true;
  location: Location;
  /** false for `?hours=0`: drop each day's hourly data */
  includeHours: boolean;
};

/** Description of every point location, shown by the frontend */
export const POINT_DESCRIPTION = 'Current location';
/** `Location.region` of a point location; there is no matching Region */
export const POINT_REGION = 'point';

// Plain decimal numbers only: no hex, exponents, Infinity or empty strings
const DECIMAL = /^[+-]?\d*\.?\d*$/;

function parseCoordinate(value: unknown, limit: number): number | null {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!DECIMAL.test(text) || !/\d/.test(text)) {
    return null;
  }
  const n = Number(text);
  return Number.isFinite(n) && Math.abs(n) <= limit ? n : null;
}

/**
 * Rounds to 2 decimals (~1 km): coarse enough for privacy, and nearby
 * requests share a cache entry. Returns the number and its fixed-width text.
 */
export function roundCoordinate(value: number): [number, string] {
  const text = (Math.round(value * 100) / 100).toFixed(2);
  // '-0.00' -> '0.00', so -0.001 and 0.001 share a name
  const normalized = Number(text) === 0 ? '0.00' : text;
  return [Number(normalized), normalized];
}

/** A Location for rounded coordinates, named e.g. point_47.61_-122.33 */
export function pointLocation(lat: number, lon: number): Location {
  const [latitude, latText] = roundCoordinate(lat);
  const [longitude, lonText] = roundCoordinate(lon);
  return {
    name: `point_${latText}_${lonText}`,
    region: POINT_REGION,
    description: POINT_DESCRIPTION,
    latitude,
    longitude
  };
}

/**
 * Validates `?lat=&lon=[&hours=0]` for the point forecast endpoint.
 * @param examplePath e.g. '/forecasts/point/real', used in the error hint
 */
export function validatePointRequest(
  query: { lat?: unknown; lon?: unknown; hours?: unknown },
  examplePath: string
): ValidatedPointRequest | ValidationError {
  const example = `${examplePath}?lat=47.61&lon=-122.33`;
  if (query.lat === undefined || query.lon === undefined) {
    return {
      ok: false,
      status: 400,
      body: {
        error: 'Missing required parameter: lat and lon',
        message: 'Please provide lat and lon in decimal degrees',
        example
      }
    };
  }

  const lat = parseCoordinate(query.lat, 90);
  if (lat === null) {
    return {
      ok: false,
      status: 400,
      body: {
        error: 'Invalid lat',
        message: 'lat must be a decimal number between -90 and 90',
        example
      }
    };
  }

  const lon = parseCoordinate(query.lon, 180);
  if (lon === null) {
    return {
      ok: false,
      status: 400,
      body: {
        error: 'Invalid lon',
        message: 'lon must be a decimal number between -180 and 180',
        example
      }
    };
  }

  if (query.hours !== undefined && query.hours !== '0' && query.hours !== '1') {
    return {
      ok: false,
      status: 400,
      body: {
        error: 'Invalid hours',
        message: 'hours must be 0 (no hourly data) or 1 (default)',
        example: `${example}&hours=0`
      }
    };
  }

  return {
    ok: true,
    location: pointLocation(lat, lon),
    includeHours: query.hours !== '0'
  };
}
