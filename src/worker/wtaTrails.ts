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
// A listing request looks up to IN_REQUEST missing reports before it answers
// and the rest after (ctx.waitUntil), a few WTA requests at a time, within
// MAX_FETCHES. A report still missing has no `trails` field, so the app can
// tell "not yet" from "none". Nothing is stored when WTA fails, so it's tried
// again on the next request.

import {
  fetchHike,
  fetchTrailsHiked,
  HikeRef,
  isReportId
} from '../api/wta/wtaTrails';
import { Trail, TripReport } from '../interfaces/wta/TripReport';

/** Reports looked up before the listing answers */
export const IN_REQUEST = 10;
/** And how long it waits for them; the rest finish in the background */
const IN_REQUEST_MS = 4000;
/**
 * WTA pages per request, answered or not. Workers Free allows 50
 * subrequests; the route itself makes up to 3 (cache read, listing, write).
 */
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

/**
 * The reports with `trails` from KV; reports not stored yet are looked up
 * (see the top of this file). Never throws: a KV or WTA failure leaves
 * reports without `trails`.
 */
export async function addTrails(
  reports: TripReport[],
  kv: KVNamespace,
  waitUntil: (p: Promise<unknown>) => void
): Promise<TripReport[]> {
  const found = new Map<string, Trail[]>();
  const stored = await Promise.all(
    reports.map(async (r) => ({
      id: r.id,
      trails: isReportId(r.id)
        ? await readJson<Trail[]>(kv, reportKey(r.id))
        : null
    }))
  );
  const missing: string[] = [];
  stored.forEach(({ id, trails }) => {
    if (trails) found.set(id, trails);
    else if (isReportId(id) && !missing.includes(id)) missing.push(id);
  });

  if (missing.length > 0) {
    const lookUp = lookup(kv);
    const fill = (ids: string[]) =>
      eachLimited(ids, CONCURRENCY, async (id) => {
        const trails = await lookUp(id);
        if (trails) found.set(id, trails);
      });
    const now = fill(missing.slice(0, IN_REQUEST));
    // Whatever isn't done by then still finishes, after the answer
    waitUntil(now.then(() => fill(missing.slice(IN_REQUEST))));
    await Promise.race([
      now,
      new Promise((resolve) => setTimeout(resolve, IN_REQUEST_MS))
    ]);
  }

  // Copies, so a lookup finishing later doesn't change what was sent
  return reports.map((r) => {
    const trails = found.get(r.id);
    return trails ? { ...r, trails } : r;
  });
}
