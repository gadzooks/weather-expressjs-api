// Trails on trip reports, kept in Workers KV (binding WTA). The app uses them
// to show the avalanche danger where each report's hike goes.
//
//   wta:report:<id>  → Trail[]  no expiry; [] for a report naming no hike
//   wta:hike:<slug>  → Trail    90 days, so WTA's occasional edits come in
//
// A report's trails never change once posted, so each report page is fetched
// from WTA once, ever. Hike facts are copied into every report that names the
// hike, so a report is one read; wta:hike:<slug> is only there so 30 reports
// of Mount Si fetch its page once.
//
// The listing (/api/wta/reports) only reads KV, so trip reports show at once.
// The app then asks /api/wta/trails for the reports still missing, up to
// MAX_IDS at a time, in the background; those are looked up from WTA a few
// requests at a time, within MAX_FETCHES. A report not looked up yet has no
// `trails` field, so the app can tell "not yet" from "none". Nothing is
// stored when WTA fails, so it's tried again on the next request.
//
// Each trail also gets `terrain` from wta:terrain:<slug> (the nightly job's,
// src/terrain/entry.ts) as the response is built: one read per hike, and
// only for a good match. Trails are stored without it, since the job may
// work a hike out after its reports are stored.

import {
  fetchHike,
  fetchTrailsHiked,
  HikeRef,
  isReportId
} from '../api/wta/wtaTrails';
import { Trail, TrailTerrain, TripReport } from '../interfaces/wta/TripReport';
import { TerrainEntry, terrainKey } from '../terrain/entry';

/** Reports per /api/wta/trails request */
export const MAX_IDS = 10;
/** WTA pages per request. Workers Free allows 50 subrequests. */
export const MAX_FETCHES = 40;
/** WTA requests at a time */
const CONCURRENCY = 3;
const HIKE_TTL_S = 90 * 24 * 60 * 60;

export const reportKey = (id: string) => `wta:report:${id}`;
export const hikeKey = (slug: string) => `wta:hike:${slug}`;

/** Runs `work` on each item, `limit` at a time */
async function eachLimited<T>(
  items: T[],
  limit: number,
  work: (item: T) => Promise<void>
): Promise<void> {
  const queue = [...items];
  const worker = async () => {
    for (let item = queue.shift(); item !== undefined; item = queue.shift()) {
      await work(item);
    }
  };
  await Promise.all(Array.from({ length: limit }, worker));
}

async function readJson<T>(kv: KVNamespace, key: string): Promise<T | null> {
  try {
    return await kv.get<T>(key, 'json');
  } catch (err) {
    console.error('WTA KV read failed:', key, err);
    return null;
  }
}

/** What the app gets of a terrain entry: only a good match */
export function trailTerrain(
  entry: TerrainEntry | null
): TrailTerrain | undefined {
  if (entry?.verdict !== 'good' || entry.lengthMi === undefined) return;
  return {
    lengthMi: entry.lengthMi,
    along: (entry.along || [])
      .filter((a) => a.mi >= 0.1 && !a.name.startsWith('('))
      .slice(0, 3)
      .map((a) => a.name),
    ...(entry.exposure && { exposure: entry.exposure })
  };
}

/** The trails, each with its terrain where the job has found it */
async function withTerrain(
  lists: Trail[][],
  kv: KVNamespace
): Promise<Trail[][]> {
  const slugs = [...new Set(lists.flat().map((t) => t.slug))];
  const terrain = new Map<string, TrailTerrain>();
  await Promise.all(
    slugs.map(async (slug) => {
      const found = trailTerrain(
        await readJson<TerrainEntry>(kv, terrainKey(slug))
      );
      if (found) terrain.set(slug, found);
    })
  );
  return lists.map((trails) =>
    trails.map((t) => {
      const found = terrain.get(t.slug);
      return found ? { ...t, terrain: found } : t;
    })
  );
}

/** Looks up reports' trails, sharing one fetch budget and hike lookups */
function lookup(kv: KVNamespace) {
  let fetchesLeft = MAX_FETCHES;
  const hikes = new Map<string, Promise<Trail | null>>();

  const takeFetch = () => {
    if (fetchesLeft <= 0) throw new Error('WTA fetch budget used up');
    fetchesLeft -= 1;
  };

  const hike = (ref: HikeRef) => {
    let found = hikes.get(ref.slug);
    if (!found) {
      found = (async () => {
        const stored = await readJson<Trail>(kv, hikeKey(ref.slug));
        if (stored) return stored;
        takeFetch();
        const trail = await fetchHike(ref);
        // A page without coordinates or high point isn't stored: it's
        // looked at again the next time a report names it
        if (trail) {
          await kv.put(hikeKey(ref.slug), JSON.stringify(trail), {
            expirationTtl: HIKE_TTL_S
          });
        }
        return trail;
      })();
      hikes.set(ref.slug, found);
    }
    return found;
  };

  /** The report's trails, stored; undefined when WTA couldn't be read */
  return async (id: string): Promise<Trail[] | undefined> => {
    try {
      takeFetch();
      const refs = await fetchTrailsHiked(id);
      const trails: Trail[] = [];
      for (const ref of refs) {
        const trail = await hike(ref);
        if (trail) trails.push(trail);
      }
      await kv.put(reportKey(id), JSON.stringify(trails));
      return trails;
    } catch (err) {
      console.error('WTA trails lookup failed:', id, String(err));
      return undefined;
    }
  };
}

async function readStored(
  ids: string[],
  kv: KVNamespace
): Promise<Map<string, Trail[]>> {
  const found = new Map<string, Trail[]>();
  await Promise.all(
    [...new Set(ids)].filter(isReportId).map(async (id) => {
      const trails = await readJson<Trail[]>(kv, reportKey(id));
      if (trails) found.set(id, trails);
    })
  );
  return found;
}

/**
 * The reports with the `trails` KV already has (no WTA requests, so the
 * listing answers at once). Never throws.
 */
export async function addStoredTrails(
  reports: TripReport[],
  kv: KVNamespace
): Promise<TripReport[]> {
  const stored = await readStored(
    reports.map((r) => r.id),
    kv
  );
  const ids = [...stored.keys()];
  const lists = await withTerrain(
    ids.map((id) => stored.get(id) as Trail[]),
    kv
  );
  const found = new Map(ids.map((id, i) => [id, lists[i]]));
  return reports.map((r) => {
    const trails = found.get(r.id);
    return trails ? { ...r, trails } : r;
  });
}

/**
 * Each report's trails: from KV, else looked up from WTA and stored. A
 * report WTA couldn't be read for (or past the fetch budget) is left out,
 * to be asked for again. Never throws.
 */
export async function trailsFor(
  ids: string[],
  kv: KVNamespace
): Promise<Record<string, Trail[]>> {
  const found = await readStored(ids, kv);
  const missing = [...new Set(ids)].filter(
    (id) => isReportId(id) && !found.has(id)
  );
  if (missing.length > 0) {
    const lookUp = lookup(kv);
    await eachLimited(missing, CONCURRENCY, async (id) => {
      const trails = await lookUp(id);
      if (trails) found.set(id, trails);
    });
  }
  const done = [...found.keys()];
  const lists = await withTerrain(
    done.map((id) => found.get(id) as Trail[]),
    kv
  );
  return Object.fromEntries(done.map((id, i) => [id, lists[i]]));
}
