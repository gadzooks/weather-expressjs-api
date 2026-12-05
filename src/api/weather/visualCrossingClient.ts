// visualCrossingClient.ts
// Runtime-agnostic Visual Crossing client (uses global fetch, no process.env).
// Shared by the Express/Lambda app and the Cloudflare Worker.

import Forecast from '../../interfaces/forecast/Forecast';
import { Location } from '../../interfaces/geo/Location';

// # https://weather.visualcrossing.com/VisualCrossingWebServices/rest/services/timeline/38.96972,-77.38519?key=YOUR_KEY&include=obs,fcst
export const VC_URL =
  'https://weather.visualcrossing.com/VisualCrossingWebServices/rest/services/timeline/';
export const VC_OPTIONS =
  '&include=obs,fcst,alerts,hours&alertLevel=detail&elements=add%3Aaqius%2Cadd%3Apm2p5';

export interface VisualCrossingClientOptions {
  apiKey: string;
  /** Request timeout in milliseconds (default 1000) */
  timeoutMs?: number;
  /**
   * Extra fetch options, e.g. Cloudflare's `{ cf: { cacheTtl } }` to edge-cache
   * each upstream response. Typed loosely so Node builds don't need CF types.
   */
  fetchInit?: Record<string, unknown>;
}

export interface VisualCrossingClient {
  getForecast: (location: Location) => Promise<Forecast | null>;
}

export function buildForecastUrl(location: Location, apiKey: string): string {
  return (
    `${VC_URL}${location.latitude},${location.longitude}` +
    `?key=${apiKey}` +
    VC_OPTIONS
  );
}

export function createVisualCrossingClient(
  options: VisualCrossingClientOptions
): VisualCrossingClient {
  const { apiKey, timeoutMs = 1_000, fetchInit = {} } = options;

  return {
    getForecast: async (location: Location): Promise<Forecast | null> => {
      const url = buildForecastUrl(location, apiKey);
      console.log(`calling : ${url.replace(apiKey, 'VC_API_KEY')}`);

      const response = await fetch(url, {
        ...fetchInit,
        signal: AbortSignal.timeout(timeoutMs)
      });

      if (!response.ok) {
        throw new Error(
          `HTTP error! status: ${response.status} ${response.statusText}`
        );
      }

      return (await response.json()) as Forecast;
    }
  };
}
