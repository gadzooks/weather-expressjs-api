// requestValidation.ts
// Runtime-agnostic validation for forecast request parameters. Returns either
// the resolved values or an HTTP status + JSON body, so Express and the Worker
// produce identical error responses.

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
