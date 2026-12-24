// Small geometry helpers for the terrain job (src/terrain). Distances are
// flat-earth: fine over the few km of one hike.

export interface LatLon {
  lat: number;
  lon: number;
}

const RAD = Math.PI / 180;
const EARTH_M = 6371000;
export const M_PER_MI = 1609.344;
export const FT_PER_M = 3.28084;

/** Metres between two points a few km apart */
export function distanceM(a: LatLon, b: LatLon): number {
  const x = (b.lon - a.lon) * RAD * Math.cos(((a.lat + b.lat) / 2) * RAD);
  const y = (b.lat - a.lat) * RAD;
  return Math.hypot(x, y) * EARTH_M;
}
