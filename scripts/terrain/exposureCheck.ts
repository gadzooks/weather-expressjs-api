// Checks routeExposure against the hand-kept terrain classes (weather-react
// src/model/avalancheTerrain.ts): routes from the matcher's fixtures, live
// elevation tiles (cached in cacheDir) and canopy. Prints a table.
//
//   npx esbuild scripts/terrain/exposureCheck.ts --bundle --platform=node \
//     --outfile=<tmp>/exposureCheck.js
//   node <tmp>/exposureCheck.js <cacheDir>   (from the repo's root)

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs';
import { join } from 'path';
import { gunzipSync } from 'zlib';
import { fetchCanopy, latestCanopyYear } from '../../src/terrain/canopy';
import { routeExposure } from '../../src/terrain/exposure';
import { readFixtures } from '../../src/terrain/fixtures';
import { loadGrid } from '../../src/terrain/grid';
import { matchHike } from '../../src/terrain/match';
import { fetchTile } from '../../src/terrain/terrarium';
import { MAX_REACH_M } from '../../src/terrain/exposure';

/** From weather-react's AVALANCHE_TERRAIN (sourced), 2026-12-24 */
const CLASS: Record<string, string> = {
  'granite-mountain': 'complex',
  'snow-lake': 'complex',
  'source-lake': 'challenging',
  'big-four-ice-caves': 'challenging',
  'franklin-falls': 'challenging',
  'mailbox-peak-old-trail': 'challenging',
  'lake-22-lake-twenty-two': 'challenging',
  'heather-lake-mountain-loop': 'challenging',
  'iron-goat-trail': 'challenging'
};
/** The plan's "should come out low" set */
const LOW = new Set(['mount-si', 'rattlesnake-ledge', 'little-si']);

async function main() {
  const cacheDir = process.argv[2];
  mkdirSync(join(cacheDir, 'tiles14'), { recursive: true });
  const tile = async (t: string) => {
    const file = join(cacheDir, 'tiles14', `${t.replace(/\//g, '-')}.png`);
    if (existsSync(file)) return new Uint8Array(readFileSync(file));
    const png = await fetchTile(t);
    writeFileSync(file, png);
    return png;
  };
  const year = await latestCanopyYear();
  console.log(`Canopy year ${year}`);
  const fixtures = readFixtures(
    JSON.parse(
      gunzipSync(
        readFileSync(join('src', 'terrain', '__fixtures__', 'hikes.json.gz'))
      ).toString()
    )
  );
  const rows: string[][] = [];
  for (const f of fixtures) {
    const m = await matchHike(f.hike, f.ways, f.elevationFt);
    if (m.verdict !== 'good' || !m.route) continue;
    const grid = await loadGrid(m.route, MAX_REACH_M, 14, tile);
    const canopy = await fetchCanopy(grid, year);
    const e = routeExposure(grid, canopy, m.route);
    const label = CLASS[f.hike.slug] || (LOW.has(f.hike.slug) ? 'LOW' : '');
    const dirs = Object.entries(e.startHaByAspect)
      .sort((a, b) => (b[1] as number) - (a[1] as number))
      .slice(0, 3)
      .map(([d, ha]) => `${d} ${ha}`)
      .join(' ');
    rows.push([
      f.hike.slug.slice(0, 26),
      label,
      `${Math.round(e.exposedShare * 100)}%`,
      `${e.exposedMi}`,
      `${e.crossesMi}`,
      `${e.startHa}`,
      dirs,
      e.startFt ? `${e.startFt[0]}–${e.startFt[1]}` : ''
    ]);
  }
  rows.sort((a, b) => parseInt(b[2]) - parseInt(a[2]));
  const head = [
    'hike',
    'class',
    'exposed',
    'exp mi',
    'cross mi',
    'start ha',
    'faces (ha)',
    'start ft'
  ];
  for (const r of [head, ...rows]) {
    console.log(
      r.map((c, i) => c.padEnd([27, 12, 8, 7, 9, 9, 24, 12][i])).join('')
    );
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
