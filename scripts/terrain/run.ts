// The terrain job (weather-react docs/AVALANCHE-TERRAIN-PLAN.md, T4): for
// each hike in Workers KV (wta:hike:<slug>, the hikes trip reports have
// named) without wta:terrain:<slug>, find its route in OSM (matchHike) and
// store the result. Run nightly by .github/workflows/terrain.yml; by hand:
//
//   npx esbuild scripts/terrain/run.ts --bundle --platform=node \
//     --outfile=<tmp>/terrain.js
//   node <tmp>/terrain.js --env staging [--limit 40] [--dry-run]
//
// KV goes through wrangler (CLOUDFLARE_API_TOKEN in CI, your login locally).
//
// What is stored, and for how long: src/terrain/entry.ts.

import { execFileSync } from 'child_process';
import { mkdtempSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { fetchHike } from '../../src/api/wta/wtaTrails';
import { Trail } from '../../src/interfaces/wta/TripReport';
import {
  entryFor,
  hikeSlug,
  RETRY_TTL_S,
  TERRAIN_VERSION,
  terrainKey,
  terrainSlug
} from '../../src/terrain/entry';
import { HikeFacts, matchHike, RouteMatch } from '../../src/terrain/match';
import { fetchPaths } from '../../src/terrain/overpass';
import { terrainElevation } from '../../src/terrain/terrarium';

/** Hikes per Overpass request */
const GROUP = 5;

interface Args {
  env: string;
  limit: number;
  dryRun: boolean;
}

function parseArgs(argv: string[]): Args {
  const args: Args = { env: '', limit: 40, dryRun: false };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--env') args.env = argv[++i];
    else if (argv[i] === '--limit') args.limit = Number(argv[++i]);
    else if (argv[i] === '--dry-run') args.dryRun = true;
    else throw new Error(`Unknown argument ${argv[i]}`);
  }
  if (!['staging', 'prod'].includes(args.env))
    throw new Error('--env staging|prod');
  if (!(args.limit > 0)) throw new Error('--limit must be a positive number');
  return args;
}

/** A wrangler KV command on the env's WTA namespace; its stdout */
function wrangler(env: string, args: string[]): string {
  return execFileSync(
    join('node_modules', '.bin', 'wrangler'),
    ['kv', ...args, '--binding', 'WTA', '--env', env, '--remote'],
    {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'inherit'],
      maxBuffer: 64 << 20
    }
  );
}

/** wrangler prints JSON after any config warnings */
const jsonOut = <T>(out: string): T =>
  JSON.parse(out.slice(out.search(/[[{]/)));

interface KeyInfo {
  name: string;
  metadata?: { v?: number };
}

const listKeys = (env: string, prefix: string) =>
  jsonOut<KeyInfo[]>(wrangler(env, ['key', 'list', '--prefix', prefix]));

function getValues(
  env: string,
  keys: string[],
  dir: string
): Record<string, string | null> {
  const values: Record<string, string | null> = {};
  for (let i = 0; i < keys.length; i += 100) {
    const file = join(dir, `get-${i}.json`);
    writeFileSync(file, JSON.stringify(keys.slice(i, i + 100)));
    Object.assign(values, jsonOut(wrangler(env, ['bulk', 'get', file])));
  }
  return values;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const dir = mkdtempSync(join(tmpdir(), 'terrain-'));

  const done = new Set(
    listKeys(args.env, 'wta:terrain:')
      .filter((k) => k.metadata?.v === TERRAIN_VERSION)
      .map((k) => terrainSlug(k.name))
  );
  const todo = listKeys(args.env, 'wta:hike:')
    .map((k) => hikeSlug(k.name))
    .filter((slug) => !done.has(slug))
    .slice(0, args.limit);
  console.log(
    `${done.size} hikes done, ${todo.length} to do (limit ${args.limit})`
  );
  if (!todo.length) return;

  // The hikes, with WTA's length (hikes stored before it was read lack it)
  const values = getValues(
    args.env,
    todo.map((s) => `wta:hike:${s}`),
    dir
  );
  const hikes: HikeFacts[] = [];
  for (const slug of todo) {
    const raw = values[`wta:hike:${slug}`];
    if (!raw) continue; // expired since the listing
    let trail = JSON.parse(raw) as Trail;
    if (trail.oneWayMi === undefined) {
      try {
        trail = (await fetchHike({ slug, name: trail.name })) || trail;
      } catch (err) {
        console.log(`${slug}: WTA page failed (${err}); next time`);
        continue;
      }
      await new Promise((r) => setTimeout(r, 1000)); // one WTA page a second
    }
    hikes.push(trail);
  }

  const elevation = terrainElevation(12);
  const now = new Date();
  const puts: {
    key: string;
    value: string;
    metadata: { v: number };
    expiration_ttl?: number;
  }[] = [];
  const counts: Record<string, number> = {};
  let failedGroups = 0;
  for (let g = 0; g < hikes.length; g += GROUP) {
    const group = hikes.slice(g, g + GROUP);
    const measurable = group.filter((h) => h.oneWayMi);
    let ways: Awaited<ReturnType<typeof fetchPaths>> = [];
    try {
      if (measurable.length) ways = await fetchPaths(measurable);
    } catch (err) {
      failedGroups += 1;
      console.log(`${group.map((h) => h.slug).join(', ')}: ${err}; next time`);
      continue;
    }
    for (const hike of group) {
      let match: RouteMatch;
      try {
        match = await matchHike(hike, ways, elevation);
      } catch (err) {
        console.log(`${hike.slug}: ${err}; next time`);
        continue;
      }
      const entry = entryFor(match, hike.oneWayMi, now);
      counts[entry.verdict] = (counts[entry.verdict] || 0) + 1;
      const trails = (entry.along || [])
        .slice(0, 3)
        .map((a) => `${a.name} ${a.mi} mi`);
      console.log(
        `${entry.verdict.padEnd(11)} ${hike.slug}: ${trails.join('; ')}`
      );
      puts.push({
        key: terrainKey(hike.slug),
        value: JSON.stringify(entry),
        metadata: { v: TERRAIN_VERSION },
        ...(entry.verdict !== 'good' && { expiration_ttl: RETRY_TTL_S })
      });
    }
  }

  console.log(
    `Results: ${Object.entries(counts)
      .map(([v, n]) => `${n} ${v}`)
      .join(', ')}`
  );
  if (args.dryRun) {
    console.log(`Dry run: ${puts.length} entries not written`);
  } else if (puts.length) {
    const file = join(dir, 'put.json');
    writeFileSync(file, JSON.stringify(puts));
    wrangler(args.env, ['bulk', 'put', file]);
    console.log(`Wrote ${puts.length} entries to ${args.env}`);
  }
  // Every Overpass request failed: tell the workflow
  if (hikes.length && failedGroups === Math.ceil(hikes.length / GROUP))
    process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
