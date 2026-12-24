// OSM paths around hikes' trailheads, from the Overpass API (ODbL: credit
// "© OpenStreetMap contributors" wherever results show). A few hikes per
// request, one request at a time: it's a shared, free service.

import { HikeFacts, OsmWay, ROUTE_KINDS, searchRadiusM } from './match';

const OVERPASS = 'https://overpass-api.de/api/interpreter';

/** Paths within each hike's search radius, with their geometry */
export function overpassQuery(hikes: HikeFacts[]): string {
  const kinds = ROUTE_KINDS.join('|');
  const parts = hikes.map(
    (h) =>
      `way(around:${Math.round(searchRadiusM(h))},${h.lat},${h.lon})["highway"~"^(${kinds})$"];`
  );
  return `[out:json][timeout:180];(${parts.join('')});out body geom;`;
}

export interface OverpassOptions {
  fetchImpl?: typeof fetch;
  tries?: number;
  waitMs?: number;
}

export async function fetchPaths(
  hikes: HikeFacts[],
  { fetchImpl = fetch, tries = 4, waitMs = 20000 }: OverpassOptions = {}
): Promise<OsmWay[]> {
  let last = '';
  for (let attempt = 0; attempt < tries; attempt++) {
    if (attempt) await new Promise((r) => setTimeout(r, waitMs));
    try {
      const res = await fetchImpl(OVERPASS, {
        method: 'POST',
        headers: { 'User-Agent': 'weather-app-terrain' },
        body: new URLSearchParams({ data: overpassQuery(hikes) })
      });
      if (res.ok) {
        const body = (await res.json()) as { elements?: OsmWay[] };
        return (body.elements || []).filter((w) => w.geometry?.length);
      }
      last = `HTTP ${res.status}`;
    } catch (err) {
      last = String(err);
    }
  }
  throw new Error(`Overpass failed: ${last}`);
}
