// WSDOT mountain pass conditions (Traveler Information API).
// https://wsdot.wa.gov/traffic/api/ — needs a free access code
// (WSDOT_ACCESS_CODE). Runtime-agnostic (global fetch).
//
// The access code is in the request URL: never log the URL.

import {
  PassCondition,
  PassRestriction
} from '../../interfaces/passes/PassCondition';

const PASS_CONDITIONS_URL =
  'https://wsdot.wa.gov/Traffic/api/MountainPassConditions/MountainPassConditionsREST.svc/GetMountainPassConditionsAsJson';

const TIMEOUT_MS = 5000;

/** One pass as WSDOT sends it (fields may be null or missing) */
interface WsdotRestriction {
  RestrictionText?: string | null;
  TravelDirection?: string | null;
}

export interface WsdotPassCondition {
  DateUpdated?: string | null;
  ElevationInFeet?: number | null;
  MountainPassId: number;
  MountainPassName?: string | null;
  RestrictionOne?: WsdotRestriction | null;
  RestrictionTwo?: WsdotRestriction | null;
  RoadCondition?: string | null;
  TemperatureInFahrenheit?: number | null;
  TravelAdvisoryActive?: boolean | null;
  WeatherCondition?: string | null;
}

/**
 * WCF JSON date "/Date(1734312345000-0800)/" → ISO string. The number is
 * milliseconds since the epoch (UTC); the offset only says where it was
 * written. Also accepts a plain ISO date. null when it can't be read.
 */
export function parseWsdotDate(
  value: string | null | undefined
): string | null {
  if (!value) return null;
  // Just the leading number; the offset after it doesn't matter
  const wcf = /^\/Date\((-?\d+)/.exec(value);
  const ms = wcf ? Number(wcf[1]) : Date.parse(value);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

const clean = (text: string | null | undefined) =>
  (text || '').replace(/\s+/g, ' ').trim();

function restriction(r: WsdotRestriction | null | undefined) {
  const text = clean(r?.RestrictionText);
  return text ? { direction: clean(r?.TravelDirection), text } : null;
}

export function normalizePassCondition(raw: WsdotPassCondition): PassCondition {
  const temperature = raw.TemperatureInFahrenheit;
  return {
    id: raw.MountainPassId,
    name: clean(raw.MountainPassName),
    elevationFt: raw.ElevationInFeet ?? null,
    temperatureF:
      typeof temperature === 'number' && Number.isFinite(temperature)
        ? temperature
        : null,
    weather: clean(raw.WeatherCondition),
    roadCondition: clean(raw.RoadCondition),
    restrictions: [
      restriction(raw.RestrictionOne),
      restriction(raw.RestrictionTwo)
    ].filter((r): r is PassRestriction => r !== null),
    travelAdvisory: !!raw.TravelAdvisoryActive,
    updatedAt: parseWsdotDate(raw.DateUpdated)
  };
}

/** All passes WSDOT reports on, sorted by id. Throws on any upstream error. */
export async function fetchPassConditions(
  accessCode: string
): Promise<PassCondition[]> {
  const url = `${PASS_CONDITIONS_URL}?AccessCode=${encodeURIComponent(accessCode)}`;
  const res = await fetch(url, {
    headers: { Accept: 'application/json' },
    signal: AbortSignal.timeout(TIMEOUT_MS)
  });
  if (!res.ok) {
    throw new Error(`WSDOT pass conditions returned HTTP ${res.status}`);
  }
  const body: unknown = await res.json();
  if (!Array.isArray(body)) {
    throw new Error('WSDOT pass conditions: unexpected response');
  }
  return (body as WsdotPassCondition[])
    .filter((p) => typeof p?.MountainPassId === 'number')
    .map(normalizePassCondition)
    .sort((a, b) => a.id - b.id);
}
