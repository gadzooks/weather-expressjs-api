// What the terrain job stores per hike in Workers KV (binding WTA), next to
// the Worker's wta:hike:<slug>:
//
//   wta:terrain:<slug> → TerrainEntry, metadata { v: TERRAIN_VERSION }
//
// A good match is kept until TERRAIN_VERSION changes (the job then works
// every hike out again); anything else expires in 90 days, so OSM edits get
// another try. Only a `good` entry may be shown.

import { RouteMatch, Verdict } from './match';

/** Bump when the stored entry changes */
export const TERRAIN_VERSION = 1;
export const RETRY_TTL_S = 90 * 24 * 60 * 60;

const TERRAIN = 'wta:terrain:';
const HIKE = 'wta:hike:';
export const terrainKey = (slug: string) => `${TERRAIN}${slug}`;
export const terrainSlug = (key: string) => key.slice(TERRAIN.length);
export const hikeSlug = (key: string) => key.slice(HIKE.length);

export interface TerrainEntry {
  v: number;
  verdict: Verdict;
  /** WTA's one-way length the match was checked against */
  oneWayMi?: number;
  /** WTA's trailhead to the nearest OSM path */
  startM: number;
  /** The route, one way */
  lengthMi?: number;
  topFt?: number;
  /** Trail names along the route, longest first (at most 5) */
  along?: { name: string; mi: number }[];
  /** OSM ways, trailhead first */
  wayIds?: number[];
  computedAt: string;
}

export function entryFor(
  match: RouteMatch,
  oneWayMi: number | undefined,
  now: Date
): TerrainEntry {
  return {
    v: TERRAIN_VERSION,
    verdict: match.verdict,
    ...(oneWayMi !== undefined && { oneWayMi }),
    startM: match.startM,
    ...(match.lengthMi !== undefined && {
      lengthMi: match.lengthMi,
      topFt: match.topFt,
      along: match.along?.slice(0, 5),
      wayIds: match.wayIds
    }),
    computedAt: now.toISOString()
  };
}
