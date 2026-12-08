// forecastAssembler.ts
// Runtime-agnostic forecast normalization (no caching, no Node APIs).
// Shared by the Express/Lambda app and the Cloudflare Worker.

import Forecast from '../../interfaces/forecast/Forecast';
import {
  ForecastResponse,
  LocationsById,
  RegionsById,
  ForecastsById,
  AlertsById
} from '../../interfaces/forecast/ForecastResponse';
import { Region, RegionHash } from '../../interfaces/geo/Region';
import { Location } from '../../interfaces/geo/Location';
import Alert from '../../interfaces/forecast/Alert';
import { HourlyForecastResponse } from '../../interfaces/forecast/HourlyForecastResponse';
import DailyForecastWithHours from '../../interfaces/forecast/DailyForecastWithHours';

export type ForecastFetcher = (location: Location) => Promise<Forecast | null>;

/**
 * Builds the normalized ForecastResponse for every location in every region.
 * A failed location is logged and skipped.
 *
 * @param concurrency max locations fetched at once (default 1 = sequential).
 *   Results are always parsed in config order, so output is identical
 *   regardless of concurrency.
 */
export async function buildForecastForAllRegions(
  regionHash: RegionHash,
  getForecast: ForecastFetcher,
  concurrency: number = 1
): Promise<ForecastResponse> {
  const fcstResponse = initializeForecastResponse();

  const work: { region: Region; location: Location }[] = [];
  for (const regionKey in regionHash) {
    // eslint-disable-next-line security/detect-object-injection
    const region = regionHash[regionKey];
    for (const location of region.locations) {
      work.push({ region, location });
    }
  }

  const results: (Forecast | null)[] = new Array(work.length).fill(null);
  let next = 0;
  const worker = async () => {
    while (next < work.length) {
      const i = next++;
      try {
        // eslint-disable-next-line security/detect-object-injection
        results[i] = await getForecast(work[i].location);
      } catch (error) {
        console.error(error);
      }
    }
  };
  const workers = Math.max(1, Math.min(concurrency, work.length));
  await Promise.all(Array.from({ length: workers }, worker));

  work.forEach(({ region, location }, i) => {
    // eslint-disable-next-line security/detect-object-injection
    parseResponse(results[i], fcstResponse, region, location);
  });

  return fcstResponse;
}

/**
 * Check if cached forecast data starts from today's date (UTC).
 * Visual Crossing returns forecasts starting from today, so cached data
 * with yesterday's dates should be treated as stale.
 */
export function isForecastCurrent(forecast: ForecastResponse): boolean {
  return isFirstDateCurrent(forecast.dates?.[0]);
}

/** Today's date (YYYY-MM-DD) in the given IANA time zone. */
export function todayIn(timeZone: string, now: Date = new Date()): string {
  // en-CA formats dates as YYYY-MM-DD
  return new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).format(now);
}

/**
 * Same check from just the first forecast date (YYYY-MM-DD), for callers that
 * keep the date beside a serialized response instead of parsing it.
 *
 * @param timeZone the zone "today" is computed in. Visual Crossing dates are
 *   local to each location, so pass the locations' zone; the default 'UTC'
 *   keeps the original behavior (treats Pacific evenings as stale).
 */
export function isFirstDateCurrent(
  firstDate: string | null | undefined,
  timeZone: string = 'UTC'
) {
  if (!firstDate) {
    return false;
  }

  const today = todayIn(timeZone);

  if (firstDate !== today) {
    console.log(
      `Cached forecast is stale: first date is ${firstDate}, expected ${today}`
    );
    return false;
  }

  return true;
}

export function initializeForecastResponse() {
  const locationsById: LocationsById = {
    byId: {},
    allIds: []
  };

  const regionsById: RegionsById = {
    byId: {},
    allIds: []
  };

  const forecastsById: ForecastsById = {
    byId: {}
  };

  const alertsById: AlertsById = {};
  const allAlertIds: string[] = [];

  const fcstResponse: ForecastResponse = {
    dates: [],
    locations: locationsById,
    regions: regionsById,
    forecasts: forecastsById,
    alertsById: alertsById,
    allAlertIds: allAlertIds
  };

  return fcstResponse;
}

export function parseResponse(
  response: Forecast | null,
  fcstResponse: ForecastResponse,
  region: Region,
  location: Location
) {
  if (response !== null) {
    insertIntoRegionsById(fcstResponse, region.name, region);
    insertIntoLocationsById(fcstResponse, location.name, location);
    insertIntoForecastsById(fcstResponse, location, response);
    insertIntoDays(fcstResponse, response);
    insertIntoAlerts(fcstResponse, location, response);
  }
}

function insertIntoRegionsById(
  fcstResponse: ForecastResponse,
  regionKey: string,
  region: Region
) {
  // eslint-disable-next-line security/detect-object-injection
  let regionObject: Region = fcstResponse.regions.byId[regionKey];
  if (!regionObject) {
    regionObject = { ...region };
  }
  // eslint-disable-next-line security/detect-object-injection
  fcstResponse.regions.byId[regionKey] = regionObject;

  const allIds: string[] = fcstResponse.regions.allIds;
  if (!allIds.includes(regionKey)) {
    allIds.push(regionKey);
  }
}

function insertIntoLocationsById(
  fcstResponse: ForecastResponse,
  locationKey: string,
  location: Location
) {
  // eslint-disable-next-line security/detect-object-injection
  let locationObject: Location = fcstResponse.locations.byId[locationKey];
  if (!locationObject) {
    locationObject = { ...location };
  }
  // eslint-disable-next-line security/detect-object-injection
  fcstResponse.locations.byId[locationKey] = locationObject;

  const allIds: string[] = fcstResponse.locations.allIds;
  if (!allIds.includes(locationKey)) {
    allIds.push(locationKey);
  }
}

function insertIntoForecastsById(
  fcstResponse: ForecastResponse,
  location: Location,
  response: Forecast
) {
  fcstResponse.forecasts.byId[location.name] = response.days;
}

function insertIntoDays(fcstResponse: ForecastResponse, response: Forecast) {
  if (fcstResponse.dates.length === 0) {
    fcstResponse.dates = response.days.map((dailyForecast) => {
      return dailyForecast.datetime;
    });
  }
}

function insertIntoAlerts(
  fcstResponse: ForecastResponse,
  location: Location,
  response: Forecast
) {
  const alerts: Alert[] = response.alerts;

  if (alerts && alerts.length > 0) {
    const alertsById: AlertsById = fcstResponse.alertsById || {};
    fcstResponse.alertsById = alertsById;

    const uniqueIds = new Set<string>();

    alerts.map((weatherAlert) => {
      alertsById[weatherAlert.id] = weatherAlert;
      uniqueIds.add(weatherAlert.id);
    });

    location.alertIds = Array.from(uniqueIds);

    fcstResponse.allAlertIds.forEach((id) => uniqueIds.add(id));
    fcstResponse.allAlertIds = Array.from(uniqueIds);
  }
}

export function buildHourlyResponse(
  forecast: Forecast,
  location: Location,
  options?: { startDate?: string; endDate?: string }
): HourlyForecastResponse {
  let filteredDays = forecast.days as DailyForecastWithHours[];
  let requestedDates: string[] | undefined;

  // Apply date filtering if provided
  if (options?.startDate || options?.endDate) {
    filteredDays = filterByDateRange(
      filteredDays,
      options.startDate,
      options.endDate
    );
    requestedDates = filteredDays.map((d) => d.datetime);
  }

  // Count total hours
  const totalHours = filteredDays.reduce(
    (sum, day) => sum + (day.hours?.length || 0),
    0
  );

  return {
    location,
    days: filteredDays,
    alerts: forecast.alerts || [],
    totalHours,
    requestedDates
  };
}

function filterByDateRange(
  days: DailyForecastWithHours[],
  startDate?: string,
  endDate?: string
): DailyForecastWithHours[] {
  return days.filter((day) => {
    const date = day.datetime;
    if (startDate && date < startDate) return false;
    if (endDate && date > endDate) return false;
    return true;
  });
}
