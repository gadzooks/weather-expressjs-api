// The format of the matcher's test fixtures (__fixtures__/hikes.json.gz,
// written by scripts/terrain/makeFixtures.ts, read by match.test.ts): OSM
// ways near 39 WTA hikes, with elevations, stored compactly.

import { LatLon } from './geo';
import { ElevationFt, HikeFacts, OsmWay } from './match';

export type FixtureWay = [
  number,
  string,
  string,
  string,
  number[],
  number[],
  number[]
];

export interface HikeFixture {
  hike: HikeFacts;
  ways: FixtureWay[];
}

export interface LoadedFixture {
  hike: HikeFacts;
  ways: OsmWay[];
  elevationFt: ElevationFt;
}

export const deltas = (values: number[], step = 1): number[] =>
  values.map((v, i) => (i < step ? v : v - values[i - step]));

export function undeltas(values: number[], step = 1): number[] {
  const out: number[] = [];
  values.forEach((v, i) => out.push(i < step ? v : v + out[i - step]));
  return out;
}

const key = (p: LatLon) =>
  `${Math.round(p.lat * 1e6)},${Math.round(p.lon * 1e6)}`;

/** The fixtures as the matcher takes them */
export function readFixtures(raw: HikeFixture[]): LoadedFixture[] {
  return raw.map(({ hike, ways }) => {
    const feet = new Map<string, number>();
    const osm = ways.map(
      ([id, name, highway, piste, dNodes, dCoords, dElev]) => {
        const nodes = undeltas(dNodes);
        const coords = undeltas(dCoords, 2);
        const elev = undeltas(dElev);
        const geometry = nodes.map((_, i) => ({
          lat: coords[2 * i] / 1e6,
          lon: coords[2 * i + 1] / 1e6
        }));
        geometry.forEach((p, i) => feet.set(key(p), elev[i]));
        const tags: Record<string, string> = { highway };
        if (name) tags.name = name;
        if (piste) tags['piste:type'] = piste;
        return { id, tags, nodes, geometry };
      }
    );
    const elevationFt = async (p: LatLon) => {
      const ft = feet.get(key(p));
      if (ft === undefined)
        throw new Error(`No elevation in the fixture at ${key(p)}`);
      return ft;
    };
    return { hike, ways: osm, elevationFt };
  });
}
