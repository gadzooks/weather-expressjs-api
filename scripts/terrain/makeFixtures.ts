// Builds src/terrain/__fixtures__/hikes.json.gz for the matcher's tests:
// each hike's facts, the OSM ways its search reaches, and their elevations
// (feet, z12 tiles), so the tests run offline. Compact (see FixtureWay in
// src/terrain/fixtures.ts) and gzipped, about 1 MB. Re-run after changing
// how far the search reaches.
//
//   npx esbuild scripts/terrain/makeFixtures.ts --bundle --platform=node \
//     --outfile=<tmp>/makeFixtures.js
//   node <tmp>/makeFixtures.js <hikes.json> <cacheDir>
//
// hikes.json: HikeFacts[] (scripts/terrain-prototype/hikes.json). cacheDir
// keeps Overpass answers (osm-*.json) and tiles, so a re-run fetches nothing.

import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync
} from 'fs';
import { gzipSync } from 'zlib';
import { join } from 'path';
import { deltas, FixtureWay, HikeFixture } from '../../src/terrain/fixtures';
import { LatLon } from '../../src/terrain/geo';
import { HikeFacts, matchHike, OsmWay } from '../../src/terrain/match';
import { fetchPaths } from '../../src/terrain/overpass';
import { fetchTile, terrainElevation } from '../../src/terrain/terrarium';

// Run from the repo's root
const OUT = join('src', 'terrain', '__fixtures__', 'hikes.json.gz');
const GROUP = 5;
const pointKey = (p: LatLon) => `${p.lat},${p.lon}`;

async function main() {
  const [hikesFile, cacheDir] = process.argv.slice(2);
  const hikes = (
    JSON.parse(readFileSync(hikesFile, 'utf8')) as HikeFacts[]
  ).filter((h) => h.lat && h.oneWayMi);
  mkdirSync(join(cacheDir, 'tiles'), { recursive: true });

  // Overpass answers: cached ones, else fetched a group at a time
  const ways = new Map<number, OsmWay>();
  const addAll = (list: OsmWay[]) => list.forEach((w) => ways.set(w.id, w));
  for (const f of readdirSync(cacheDir).filter((f) =>
    /^osm-.*\.json$/.test(f)
  )) {
    addAll(JSON.parse(readFileSync(join(cacheDir, f), 'utf8')));
  }
  if (!ways.size) {
    for (let g = 0; g < hikes.length; g += GROUP) {
      const group = hikes.slice(g, g + GROUP);
      const list = await fetchPaths(group);
      writeFileSync(
        join(cacheDir, `osm-${g / GROUP}.json`),
        JSON.stringify(list)
      );
      addAll(list);
    }
  }
  const all = [...ways.values()];

  const tile = async (t: string) => {
    const file = join(cacheDir, 'tiles', `${t.replace(/\//g, '-')}.png`);
    if (existsSync(file)) return new Uint8Array(readFileSync(file));
    const png = await fetchTile(t);
    writeFileSync(file, png);
    return png;
  };
  const elevation = terrainElevation(12, tile);

  const out: HikeFixture[] = [];
  for (const hike of hikes) {
    const asked = new Set<string>();
    const match = await matchHike(hike, all, (p) => {
      asked.add(pointKey(p));
      return elevation(p);
    });
    const kept: FixtureWay[] = [];
    for (const w of all.filter((w) =>
      w.geometry.some((p) => asked.has(pointKey(p)))
    )) {
      const e: number[] = [];
      for (const p of w.geometry) e.push(Math.round(await elevation(p)));
      kept.push([
        w.id,
        w.tags?.name || '',
        w.tags?.highway || '',
        w.tags?.['piste:type'] || '',
        deltas(w.nodes),
        deltas(
          w.geometry.flatMap((p) => [
            Math.round(p.lat * 1e6),
            Math.round(p.lon * 1e6)
          ]),
          2
        ),
        deltas(e)
      ]);
    }
    const { slug, name, lat, lon, topFt, oneWayMi } = hike;
    out.push({ hike: { slug, name, lat, lon, topFt, oneWayMi }, ways: kept });
    console.error(slug, match.verdict, kept.length, 'ways');
  }
  writeFileSync(OUT, gzipSync(JSON.stringify(out), { level: 9 }));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
