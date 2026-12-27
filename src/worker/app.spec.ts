// Worker integration tests: run inside workerd with the real Cache API and
// rate-limit bindings from wrangler.toml. Upstream fetches are mocked.
import {
  createExecutionContext,
  env,
  waitOnExecutionContext
} from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import app from './app';
import { issueSession, TURNSTILE_VERIFY_URL } from './auth';
import { Env } from './env';
import { regionHash } from './regions';
import { FORECAST_TIME_ZONE } from './forecastService';
import { todayIn } from '../api/weather/forecastAssembler';
import { TripReport } from '../interfaces/wta/TripReport';
import { MAX_FETCHES, MAX_IDS } from './wtaTrails';
import { Trail } from '../interfaces/wta/TripReport';

const TOTAL_LOCATIONS = Object.values(regionHash).reduce(
  (n, r) => n + r.locations.length,
  0
);
// Visual Crossing dates are local (Pacific), as the cache freshness check expects
const today = () => todayIn(FORECAST_TIME_ZONE);

let ip = 0;
// One session token per test (AUTH_MODE is "required" in the top-level
// wrangler.toml vars, which the tests use)
let sessionToken = '';

// Each test gets its own client IP so rate limits don't leak between tests,
// and its own cache version so cache entries don't either. Requests carry the
// test's session token unless `auth: false` or an Authorization header is set.
async function request(
  path: string,
  init: RequestInit & { auth?: boolean } = {},
  envOverrides: Record<string, unknown> = {}
) {
  const { auth = true, ...requestInit } = init;
  const headers = new Headers(requestInit.headers);
  if (!headers.has('CF-Connecting-IP')) {
    headers.set('CF-Connecting-IP', `10.0.0.${ip}`);
  }
  if (auth && !headers.has('Authorization')) {
    headers.set('Authorization', `Bearer ${sessionToken}`);
  }
  const ctx = createExecutionContext();
  const res = await app.request(
    `https://weather.test${path}`,
    { ...requestInit, headers },
    { ...env, CACHE_VERSION: `test-${ip}`, ...envOverrides },
    ctx
  );
  await waitOnExecutionContext(ctx);
  return res;
}

function forecastJson(latitude: number) {
  return {
    latitude,
    days: [
      {
        datetime: today(),
        hours: [{ datetime: '00:00:00' }, { datetime: '01:00:00' }]
      }
    ],
    alerts: []
  };
}

// Mocks Visual Crossing; `fail` decides per URL whether to return HTTP 500
function mockVisualCrossing(fail: (url: string) => boolean = () => false) {
  return vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = String(input instanceof Request ? input.url : input);
    if (fail(url)) return new Response('boom', { status: 500 });
    const lat = Number(url.split('/timeline/')[1].split(',')[0]);
    return Response.json(forecastJson(lat));
  });
}

beforeEach(async () => {
  ip++;
  sessionToken = (await issueSession(env as Env)).token;
  vi.spyOn(console, 'log').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('basic routes', () => {
  it('GET /health', async () => {
    const res = await request('/health');
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      status: 'UP',
      runtime: 'cloudflare-workers',
      // Real values in the deploy workflow (scripts/write-build-info.mjs
      // runs before the tests), placeholders locally
      build: { changes: expect.any(Array) }
    });
  });

  it('GET /geo and /geo/:regionId', async () => {
    const all = (await (await request('/geo')).json()) as object;
    expect(Object.keys(all)).toEqual(Object.keys(regionHash));

    const one = await (await request('/geo/cities')).json();
    expect(Object.keys(one as object)).toEqual(['cities']);
  });
});

describe('GET /forecasts/real', () => {
  it('builds every location once, then serves from the edge cache', async () => {
    const fetchSpy = mockVisualCrossing();

    const first = await request('/forecasts/real');
    expect(first.status).toBe(200);
    const body = (await first.json()) as {
      data: { locations: { allIds: string[] } };
    };
    expect(body.data.locations.allIds).toHaveLength(TOTAL_LOCATIONS);
    expect(fetchSpy).toHaveBeenCalledTimes(TOTAL_LOCATIONS);
    expect(first.headers.get('Cache-Control')).toBe('private, max-age=3600');

    const second = await request('/forecasts/real');
    expect(await second.json()).toEqual(body);
    expect(fetchSpy).toHaveBeenCalledTimes(TOTAL_LOCATIONS); // no new calls
  });

  it('says when the forecast was fetched, and keeps it while cached', async () => {
    mockVisualCrossing();
    const t0 = Date.now();
    const now = vi.spyOn(Date, 'now').mockReturnValue(t0);
    type Body = { data: { fetchedAt?: number } };

    const first = (await (await request('/forecasts/real')).json()) as Body;
    expect(first.data.fetchedAt).toBe(t0);

    now.mockReturnValue(t0 + 30 * 60_000);
    const second = (await (await request('/forecasts/real')).json()) as Body;
    expect(second.data.fetchedAt).toBe(t0); // the cached body's fetch time
  });

  it('serves a warm hit straight from the cache, even on Pacific evenings', async () => {
    const fetchSpy = mockVisualCrossing();
    const first = await (await request('/forecasts/real')).text();
    const second = await (await request('/forecasts/real')).text();
    expect(second).toBe(first); // byte-identical: streamed, not re-serialized
    expect(fetchSpy).toHaveBeenCalledTimes(TOTAL_LOCATIONS);
  });

  it('rebuilds when the cached body is from a previous day', async () => {
    const fetchSpy = mockVisualCrossing();
    // An entry as forecastService stores it, but dated yesterday
    const yesterday = todayIn(
      FORECAST_TIME_ZONE,
      new Date(Date.now() - 86400_000)
    );
    await caches.default.put(
      new Request(
        `https://weather.test/__cache/test-${ip}/forecasts-real-body`
      ),
      new Response('{"data":"stale"}', {
        headers: {
          'Cache-Control': 'public, max-age=3600',
          'X-Forecast-First-Date': yesterday
        }
      })
    );

    const res = await request('/forecasts/real');
    const body = (await res.json()) as {
      data: { dates: string[]; locations: { allIds: string[] } };
    };
    expect(body.data.dates[0]).toBe(today());
    expect(body.data.locations.allIds).toHaveLength(TOTAL_LOCATIONS);
    expect(fetchSpy).toHaveBeenCalledTimes(TOTAL_LOCATIONS);
  });

  it('ignores an entry without a first-date header (old format)', async () => {
    const fetchSpy = mockVisualCrossing();
    await caches.default.put(
      new Request(
        `https://weather.test/__cache/test-${ip}/forecasts-real-body`
      ),
      new Response('{"dates":[]}', {
        headers: { 'Cache-Control': 'public, max-age=3600' }
      })
    );
    const body = (await (await request('/forecasts/real')).json()) as {
      data: { locations: { allIds: string[] } };
    };
    expect(body.data.locations.allIds).toHaveLength(TOTAL_LOCATIONS);
    expect(fetchSpy).toHaveBeenCalledTimes(TOTAL_LOCATIONS);
  });

  it('stays within the Workers Free subrequest limit (50) on a cold build', async () => {
    const fetchSpy = mockVisualCrossing();
    const match = vi.spyOn(caches.default, 'match');
    const put = vi.spyOn(caches.default, 'put');

    await request('/forecasts/real');
    const subrequests =
      fetchSpy.mock.calls.length +
      match.mock.calls.length +
      put.mock.calls.length;
    expect(fetchSpy).toHaveBeenCalledTimes(TOTAL_LOCATIONS);
    expect(match).toHaveBeenCalledTimes(2); // whole response + partial build
    expect(put).toHaveBeenCalledTimes(1); // whole response
    expect(subrequests).toBeLessThanOrEqual(50);
  });

  it('does not cache a partial response; retries only failed locations', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const seattle = regionHash.cities.locations[0];
    let failSeattle = true;
    const fetchSpy = mockVisualCrossing(
      (url) => failSeattle && url.includes(`/${seattle.latitude},`)
    );

    const first = (await (await request('/forecasts/real')).json()) as {
      data: { locations: { allIds: string[] }; fetchedAt?: number };
    };
    expect(first.data.locations.allIds).toHaveLength(TOTAL_LOCATIONS - 1);
    expect(first.data.fetchedAt).toBeLessThanOrEqual(Date.now());
    expect(fetchSpy).toHaveBeenCalledTimes(TOTAL_LOCATIONS);

    failSeattle = false;
    const t0 = Date.now();
    vi.spyOn(Date, 'now').mockReturnValue(t0 + 60_000);
    const second = (await (await request('/forecasts/real')).json()) as {
      data: { locations: { allIds: string[] }; fetchedAt?: number };
    };
    expect(second.data.locations.allIds).toHaveLength(TOTAL_LOCATIONS);
    // Seattle is new, the rest are reused: it reports the oldest
    expect(second.data.fetchedAt).toBeLessThanOrEqual(t0);
    // Only Seattle was fetched again; the rest came from the partial-build entry
    expect(fetchSpy).toHaveBeenCalledTimes(TOTAL_LOCATIONS + 1);
  });

  it('returns an empty response and caches nothing when upstream is down', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const fetchSpy = mockVisualCrossing(() => true);

    for (let i = 1; i <= 2; i++) {
      const res = await request('/forecasts/real');
      const body = (await res.json()) as {
        data: { locations: { allIds: string[] } };
      };
      expect(res.status).toBe(200);
      expect(body.data.locations.allIds).toEqual([]);
      // Nothing cached: every request retries every location
      expect(fetchSpy).toHaveBeenCalledTimes(TOTAL_LOCATIONS * i);
    }
  });
});

describe('GET /forecasts/location/:name/real', () => {
  it('reports cached=false then cached=true', async () => {
    const fetchSpy = mockVisualCrossing();
    const first = (await (
      await request('/forecasts/location/seattle/real')
    ).json()) as { data: { metadata: { cached: boolean } } };
    const second = (await (
      await request('/forecasts/location/seattle/real')
    ).json()) as { data: { metadata: { cached: boolean; expiresAt: number } } };

    expect(first.data.metadata.cached).toBe(false);
    expect(second.data.metadata.cached).toBe(true);
    expect(second.data.metadata.expiresAt).toBeGreaterThan(Date.now());
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it('404s for unknown locations', async () => {
    const res = await request('/forecasts/location/nowhere/real');
    expect(res.status).toBe(404);
  });
});

describe('GET /forecasts/hourly/real', () => {
  it('returns hours for the requested location', async () => {
    mockVisualCrossing();
    const res = await request(
      `/forecasts/hourly/real?location=seattle&startDate=${today()}`
    );
    const body = (await res.json()) as {
      data: { totalHours: number; location: { name: string } };
    };
    expect(res.status).toBe(200);
    expect(body.data.location.name).toBe('seattle');
    expect(body.data.totalHours).toBe(2);
  });

  it('validates parameters', async () => {
    expect((await request('/forecasts/hourly/real')).status).toBe(400);
    expect(
      (await request('/forecasts/hourly/real?location=nowhere')).status
    ).toBe(404);
    expect(
      (await request('/forecasts/hourly/real?location=seattle&startDate=x'))
        .status
    ).toBe(400);
  });
});

describe('GET /forecasts/point/real', () => {
  type PointBody = {
    data: {
      location: { name: string; latitude: number; longitude: number };
      forecast: { datetime: string; hours?: unknown[] }[];
      alerts: { id: string }[];
      region?: unknown;
      metadata: {
        cached: boolean;
        endpoint: string;
        expiresAt: number;
        timezone: string;
        tzoffset: number;
      };
    };
  };

  // Visual Crossing for a point outside Pacific time, with an alert
  function mockPointUpstream() {
    return vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input instanceof Request ? input.url : input);
      const [lat, lon] = url.split('/timeline/')[1].split('?')[0].split(',');
      return Response.json({
        latitude: Number(lat),
        longitude: Number(lon),
        timezone: 'America/Denver',
        tzoffset: -7,
        days: [
          {
            datetime: today(),
            tempmax: 50,
            hours: [{ datetime: '00:00:00' }, { datetime: '01:00:00' }]
          }
        ],
        alerts: [{ id: 'alert-1', event: 'Winter Storm Warning' }]
      });
    });
  }

  it('returns days, alerts and the timezone, without a region', async () => {
    mockPointUpstream();
    const res = await request('/forecasts/point/real?lat=39.74&lon=-104.99');
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('private, max-age=3600');
    const { data } = (await res.json()) as PointBody;
    expect(data.location).toMatchObject({
      name: 'point_39.74_-104.99',
      description: 'Current location',
      latitude: 39.74,
      longitude: -104.99
    });
    expect(data.forecast[0]).toMatchObject({ datetime: today(), tempmax: 50 });
    expect(data.forecast[0].hours).toHaveLength(2);
    expect(data.alerts).toEqual([
      { id: 'alert-1', event: 'Winter Storm Warning' }
    ]);
    expect(data.region).toBeUndefined();
    expect(data.metadata).toMatchObject({
      cached: false,
      endpoint: 'real',
      timezone: 'America/Denver',
      tzoffset: -7
    });
    expect(data.metadata.expiresAt).toBeGreaterThan(Date.now());
  });

  it('rounds coordinates upstream; nearby points share a cache entry', async () => {
    const fetchSpy = mockPointUpstream();
    const first = (await (
      await request('/forecasts/point/real?lat=47.6062&lon=-122.3321')
    ).json()) as PointBody;
    const second = (await (
      await request('/forecasts/point/real?lat=47.6149&lon=-122.3298')
    ).json()) as PointBody;

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const url = String(fetchSpy.mock.calls[0][0]);
    expect(url).toContain('/timeline/47.61,-122.33?');
    expect(url).not.toContain('47.6062');
    expect(first.data.metadata.cached).toBe(false);
    expect(second.data.metadata.cached).toBe(true);
    expect(second.data.location.name).toBe('point_47.61_-122.33');
  });

  it('hours=0 drops hourly data (also from a cached entry)', async () => {
    const fetchSpy = mockPointUpstream();
    const withHours = (await (
      await request('/forecasts/point/real?lat=47.61&lon=-122.33')
    ).json()) as PointBody;
    const withoutHours = (await (
      await request('/forecasts/point/real?lat=47.61&lon=-122.33&hours=0')
    ).json()) as PointBody;

    expect(withHours.data.forecast[0].hours).toHaveLength(2);
    expect(withoutHours.data.forecast[0]).not.toHaveProperty('hours');
    expect(withoutHours.data.forecast[0].datetime).toBe(today());
    expect(withoutHours.data.alerts).toHaveLength(1);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it.each([
    '',
    '?lat=47.61',
    '?lon=-122.33',
    '?lat=91&lon=0',
    '?lat=0&lon=-181',
    '?lat=abc&lon=0',
    '?lat=&lon=0',
    '?lat=1e1&lon=0',
    '?lat=0&lon=1&hours=x'
  ])('400s for bad parameters: %s', async (query) => {
    const fetchSpy = mockPointUpstream();
    const res = await request(`/forecasts/point/real${query}`);
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: expect.any(String) });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('500s when upstream fails', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    mockVisualCrossing(() => true);
    const res = await request('/forecasts/point/real?lat=1&lon=2');
    expect(res.status).toBe(500);
    expect(await res.json()).toMatchObject({ error: 'Internal server error' });
  });
});

describe('POST /forecasts/clear', () => {
  it('clears cached entries in the local data center', async () => {
    const fetchSpy = mockVisualCrossing();
    await request('/forecasts/location/seattle/real');

    // Admins only (accounts.spec.ts checks the 403)
    const { token } = await issueSession(env as Env, Date.now(), {
      email: 'admin@example.com',
      role: 'admin'
    });
    const res = await request('/forecasts/clear', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` }
    });
    const body = (await res.json()) as { stats: { keysCleared: number } };
    expect(body.stats.keysCleared).toBe(1);

    await request('/forecasts/location/seattle/real');
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });
});

describe('GET /api/wta/reports', () => {
  it('requires region', async () => {
    expect((await request('/api/wta/reports')).status).toBe(400);
  });

  it('caches trip reports', async () => {
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async () => new Response('<html></html>'));
    for (let i = 0; i < 2; i++) {
      const res = await request('/api/wta/reports?region=abc');
      expect(res.status).toBe(200);
    }
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });
});

describe('GET /api/wta/reports: trails (KV)', () => {
  const WTA = 'https://www.wta.org';
  let region = 0;
  const reportId = (n: number) => `trip_report-2026-${region}.${n}`;
  // KV outlives a test, so hikes are named per test too
  const slug = (name: string | number) => `t${region}-hike-${name}`;

  // A listing of `count` reports. Report n names hike-n, except that
  // `shared` reports all name hike-shared.
  function listing(count: number) {
    const items = Array.from(
      { length: count },
      (_, i) =>
        `<div class="item"><div class="listitem-title"><a href="${WTA}/go-hiking/trip-reports/${reportId(i)}">Hike ${i} — Dec. 23, 2026</a></div></div>`
    ).join('');
    return `<html><body><div id="count-data">${count}</div><div id="trip-reports">${items}</div></body></html>`;
  }
  const reportPage = (slugs: string[]) =>
    `<html><body class="portaltype-trip-report"><div id="tr-related-hikes"><h2>Trails Hiked</h2>${slugs
      .map(
        (name) =>
          `<div class="hike-list-banner"><h3><a href="${WTA}/go-hiking/hikes/${name}">${name}</a></h3></div>`
      )
      .join('')}</div><div id="hike-rating"></div></body></html>`;
  const hikePage = (name: string, withPlace = true) =>
    `<html><body class="portaltype-hike">${
      withPlace
        ? `<script type="application/ld+json">{"name": "${name}", "geo": {"latitude": 47.5, "longitude": -121.7}}</script>`
        : ''
    }<dl class="hike-stats"><div class="hike-stats__stat"><dt>Elevation Gain</dt><dd>3,150 feet</dd></div><div class="hike-stats__stat"><dt>Highest Point</dt><dd>3,900 feet</dd></div></dl></body></html>`;

  interface WtaMock {
    /** Report n's hikes */
    slugsFor?: (n: number) => string[];
    /** URLs that get a 503 */
    fail?: (url: string) => boolean;
    /** Hikes whose page has no coordinates */
    noPlace?: string[];
  }

  function mockWta(
    count: number,
    {
      slugsFor = (n) => [slug(n)],
      fail = () => false,
      noPlace = []
    }: WtaMock = {}
  ) {
    const calls: string[] = [];
    const spy = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async (input) => {
        const url = String(input instanceof Request ? input.url : input);
        calls.push(url);
        if (fail(url)) return new Response('busy', { status: 503 });
        if (url.includes('@@search_tripreport_listing')) {
          return new Response(listing(count));
        }
        const report = url.match(/trip_report-2026-\d+\.(\d+)$/);
        if (report)
          return new Response(reportPage(slugsFor(Number(report[1]))));
        const hike = url.match(/hikes\/([^/]+)$/);
        if (hike) {
          return new Response(hikePage(hike[1], !noPlace.includes(hike[1])));
        }
        return new Response('not found', { status: 404 });
      });
    return { spy, calls };
  }

  const reportsOf = async (res: Response) =>
    ((await res.json()) as { data: { reports: TripReport[] } }).data.reports;
  const trailsOf = async (res: Response) =>
    ((await res.json()) as { data: { trails: Record<string, Trail[]> } }).data
      .trails;
  const ids = (from: number, to: number) =>
    Array.from({ length: to - from }, (_, i) => reportId(from + i)).join(',');
  const trailsFor = (list: string) => request(`/api/wta/trails?ids=${list}`);

  beforeEach(() => {
    region++;
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  it('the listing answers from KV alone; /trails looks up the rest', async () => {
    const count = 4;
    const { calls } = mockWta(count, {
      slugsFor: (n) => (n % 2 ? [slug('shared')] : [slug(n)])
    });
    const put = vi.spyOn(env.WTA!, 'put');

    // Nothing stored yet: no trails, and no WTA request but the listing
    const first = await reportsOf(
      await request(`/api/wta/reports?region=r${region}`)
    );
    expect(first.every((r) => r.trails === undefined)).toBe(true);
    expect(calls).toHaveLength(1);

    calls.length = 0;
    const res = await trailsFor(ids(0, count));
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    const trails = await trailsOf(res);
    expect(Object.keys(trails)).toHaveLength(count);
    expect(trails[reportId(0)]).toEqual([
      {
        slug: slug(0),
        name: slug(0),
        lat: 47.5,
        lon: -121.7,
        topFt: 3900,
        gainFt: 3150
      }
    ]);
    // Each report and each hike page fetched and stored once
    const hikes = new Set([slug(0), slug(2), slug('shared')]);
    expect(calls.filter((u) => u.includes('/trip-reports/'))).toHaveLength(
      count
    );
    expect(calls.filter((u) => u.includes('/hikes/'))).toHaveLength(hikes.size);
    expect(put).toHaveBeenCalledTimes(count + hikes.size);

    // Next time: the listing has them, from KV, with no WTA request
    calls.length = 0;
    const second = await reportsOf(
      await request(`/api/wta/reports?region=r${region}`)
    );
    expect(second.every((r) => r.trails?.length === 1)).toBe(true);
    expect(calls).toEqual([]);
    // And /trails reads them from KV too
    await trailsFor(ids(0, count));
    expect(calls).toEqual([]);
  });

  it('adds terrain from the job to good matches, without storing it', async () => {
    mockWta(3);
    const exposure = {
      exposedMi: 2.63,
      exposedShare: 0.74,
      crossesMi: 0.14,
      startHa: 40.8,
      startHaByAspect: { S: 16.3, SW: 8.8 },
      startFt: [3564, 6232]
    };
    await env.WTA!.put(
      `wta:terrain:${slug(0)}`,
      JSON.stringify({
        v: 2,
        verdict: 'good',
        startM: 19,
        lengthMi: 3.6,
        topFt: 4412,
        along: [
          { name: 'Snow Lake Trail', mi: 3.3 },
          { name: '(unnamed path)', mi: 0.2 },
          { name: 'Rock Creek Trail', mi: 0.2 },
          { name: 'Wright Mountain Trail', mi: 0.05 }
        ],
        exposure,
        computedAt: '2026-12-24T09:32:14.599Z'
      })
    );
    await env.WTA!.put(
      `wta:terrain:${slug(1)}`,
      JSON.stringify({ v: 2, verdict: 'unconfirmed', startM: 5, lengthMi: 6 })
    );
    const terrain = {
      lengthMi: 3.6,
      along: ['Snow Lake Trail', 'Rock Creek Trail'],
      exposure
    };

    const trails = await trailsOf(await trailsFor(ids(0, 3)));
    expect(trails[reportId(0)][0].terrain).toEqual(terrain);
    expect(trails[reportId(1)][0].terrain).toBeUndefined();
    expect(trails[reportId(2)][0].terrain).toBeUndefined();
    // The stored report has no terrain: it's read fresh each time
    const stored = await env.WTA!.get<Trail[]>(
      `wta:report:${reportId(0)}`,
      'json'
    );
    expect(stored![0].terrain).toBeUndefined();

    const listed = await reportsOf(
      await request(`/api/wta/reports?region=r${region}`)
    );
    expect(listed[0].trails![0].terrain).toEqual(terrain);
    expect(listed[1].trails![0].terrain).toBeUndefined();
  });

  it('/trails takes 1 to MAX_IDS trip report ids', async () => {
    mockWta(0);
    expect((await request('/api/wta/trails')).status).toBe(400);
    expect((await trailsFor(ids(0, MAX_IDS + 1))).status).toBe(400);
    expect((await trailsFor('not-a-report')).status).toBe(400);
    expect((await trailsFor(ids(0, MAX_IDS))).status).toBe(200);
  });

  it('/trails needs a session', async () => {
    const res = await request(`/api/wta/trails?ids=${reportId(0)}`, {
      auth: false
    });
    expect(res.status).toBe(401);
  });

  it('stays within the WTA fetch budget', async () => {
    // Report pages that name 4 hikes each: 50 pages for 10 reports
    const { calls } = mockWta(MAX_IDS, {
      slugsFor: (n) => [1, 2, 3, 4].map((h) => slug(`${n}-${h}`))
    });
    const trails = await trailsOf(await trailsFor(ids(0, MAX_IDS)));
    expect(calls.length).toBe(MAX_FETCHES);
    expect(Object.keys(trails).length).toBeLessThan(MAX_IDS);
  });

  it('a WTA failure leaves a report out, stores nothing, and is retried', async () => {
    const { calls } = mockWta(2, { fail: (u) => u.endsWith(`/${slug(1)}`) });
    const put = vi.spyOn(env.WTA!, 'put');
    const res = await trailsFor(ids(0, 2));
    expect(res.status).toBe(200);
    const trails = await trailsOf(res);
    expect(trails[reportId(0)]).toHaveLength(1);
    expect(trails[reportId(1)]).toBeUndefined();
    expect(put).toHaveBeenCalledTimes(2); // report 0 and hike-0

    calls.length = 0;
    await trailsFor(ids(0, 2));
    expect(calls.some((u) => u.endsWith(reportId(1)))).toBe(true);
    expect(calls.some((u) => u.endsWith(reportId(0)))).toBe(false);
  });

  it('leaves out a hike page without coordinates, and stores the report', async () => {
    mockWta(1, {
      slugsFor: () => [slug(0), slug('no-place')],
      noPlace: [slug('no-place')]
    });
    const put = vi.spyOn(env.WTA!, 'put');
    const trails = await trailsOf(await trailsFor(reportId(0)));
    expect(trails[reportId(0)].map((t) => t.slug)).toEqual([slug(0)]);
    expect(put.mock.calls.map(([key]) => key).sort()).toEqual([
      `wta:hike:${slug(0)}`,
      `wta:report:${reportId(0)}`
    ]);
  });

  it('a report naming no hike is stored as []', async () => {
    mockWta(1, { slugsFor: () => [] });
    expect(await trailsOf(await trailsFor(reportId(0)))).toEqual({
      [reportId(0)]: []
    });
    const [report] = await reportsOf(
      await request(`/api/wta/reports?region=r${region}`)
    );
    expect(report.trails).toEqual([]);
  });

  it('without the KV binding: no trails, and no lookups', async () => {
    const { calls } = mockWta(1);
    const [report] = await reportsOf(
      await request(
        `/api/wta/reports?region=r${region}`,
        {},
        { WTA: undefined }
      )
    );
    expect(report.trails).toBeUndefined();
    const res = await request(
      `/api/wta/trails?ids=${reportId(0)}`,
      {},
      { WTA: undefined }
    );
    expect(await trailsOf(res)).toEqual({});
    expect(calls).toHaveLength(1);
  });
});

describe('GET /passes', () => {
  const wsdotPass = {
    DateUpdated: '/Date(1797375638000-0800)/',
    MountainPassId: 11,
    MountainPassName: 'Snoqualmie Pass I-90',
    RestrictionOne: {
      RestrictionText: 'No restrictions',
      TravelDirection: 'Eastbound'
    },
    RoadCondition: 'Bare and wet',
    TemperatureInFahrenheit: 33,
    TravelAdvisoryActive: true,
    WeatherCondition: 'Overcast'
  };

  it('needs a session', async () => {
    expect((await request('/passes', { auth: false })).status).toBe(401);
  });

  it('fetches from WSDOT once, then serves from the edge cache', async () => {
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async () => Response.json([wsdotPass]));
    for (let i = 0; i < 2; i++) {
      const res = await request('/passes');
      expect(res.status).toBe(200);
      expect(res.headers.get('Cache-Control')).toContain('private');
      const { data } = (await res.json()) as {
        data: { passes: { id: number; roadCondition: string }[] };
      };
      expect(data.passes).toMatchObject([
        { id: 11, roadCondition: 'Bare and wet' }
      ]);
    }
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(String(fetchSpy.mock.calls[0][0])).toContain(
      'AccessCode=test-wsdot-code'
    );
  });

  it('502s without the access code when WSDOT fails', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(globalThis, 'fetch').mockImplementation(
      async () => new Response('denied', { status: 401 })
    );
    const res = await request('/passes');
    expect(res.status).toBe(502);
    const body = await res.text();
    expect(body).toContain('HTTP 401');
    expect(body).not.toContain('test-wsdot-code');
    expect(JSON.stringify(error.mock.calls)).not.toContain('test-wsdot-code');
  });

  it('503s when no access code is set', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const res = await request('/passes', {}, { WSDOT_ACCESS_CODE: '' });
    expect(res.status).toBe(503);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe('middleware', () => {
  it('sets CORS headers only for allowed origins', async () => {
    const allowed = await request('/health', {
      headers: { Origin: 'http://localhost:5173' }
    });
    expect(allowed.headers.get('Access-Control-Allow-Origin')).toBe(
      'http://localhost:5173'
    );

    const denied = await request('/health', {
      headers: { Origin: 'https://evil.example' }
    });
    expect(denied.headers.get('Access-Control-Allow-Origin')).toBeNull();
  });

  it('sets security headers', async () => {
    const res = await request('/health');
    expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(res.headers.get('Strict-Transport-Security')).toBeTruthy();
  });

  it('rate limits /forecasts per session', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const statuses: number[] = [];
    for (let i = 0; i < 21; i++) {
      statuses.push((await request('/forecasts/hourly/real')).status);
    }
    expect(statuses.slice(0, 20).every((s) => s === 400)).toBe(true);
    expect(statuses[20]).toBe(429);

    // A different session from the same IP has its own forecast budget
    const other = (await issueSession(env as Env)).token;
    const res = await request('/forecasts/hourly/real', {
      headers: { Authorization: `Bearer ${other}` }
    });
    expect(res.status).toBe(400);
  });

  it('answers CORS preflight for POST /auth/session', async () => {
    const res = await request('/auth/session', {
      method: 'OPTIONS',
      auth: false,
      headers: {
        Origin: 'http://localhost:5173',
        'Access-Control-Request-Method': 'POST',
        'Access-Control-Request-Headers': 'Content-Type'
      }
    });
    expect(res.status).toBe(204);
    expect(res.headers.get('Access-Control-Allow-Methods')).toContain('POST');

    // Preflights on protected routes are answered before the session check
    const forecast = await request('/forecasts/real', {
      method: 'OPTIONS',
      auth: false,
      headers: {
        Origin: 'http://localhost:5173',
        'Access-Control-Request-Method': 'GET',
        'Access-Control-Request-Headers': 'Authorization'
      }
    });
    expect(forecast.status).toBe(204);
  });
});

describe('session auth', () => {
  const protectedPaths = [
    '/geo',
    '/geo/cities',
    '/forecasts/real',
    '/forecasts/location/seattle/real',
    '/forecasts/point/real?lat=47.61&lon=-122.33',
    '/api/wta/reports?region=abc'
  ];

  // Mocks Turnstile siteverify with the given result
  function mockSiteverify(result: object, status = 200) {
    return vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input instanceof Request ? input.url : input);
      expect(url).toBe(TURNSTILE_VERIFY_URL);
      return Response.json(result, { status });
    });
  }

  const postSession = (body: unknown) =>
    request('/auth/session', {
      method: 'POST',
      auth: false,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });

  it.each(protectedPaths)('401s without a token: %s', async (path) => {
    const res = await request(path, { auth: false });
    expect(res.status).toBe(401);
    expect(await res.json()).toMatchObject({ error: 'unauthorized' });
  });

  it('keeps / and /health open', async () => {
    expect((await request('/', { auth: false })).status).toBe(200);
    expect((await request('/health', { auth: false })).status).toBe(200);
  });

  it('rejects tampered, foreign-key, expired and malformed tokens', async () => {
    const [payload, signature] = sessionToken.split('.');
    const forged = btoa(JSON.stringify({ sid: 'x', exp: 9999999999 }))
      .replace(/=+$/, '')
      .replace(/\+/g, '-')
      .replace(/\//g, '_');
    const otherKey = (
      await issueSession({ ...(env as Env), SESSION_SIGNING_KEY: 'other' })
    ).token;
    const expired = (await issueSession(env as Env, Date.now() - 2 * 3600_000))
      .token;

    for (const token of [
      `${forged}.${signature}`,
      `${payload}.${signature.slice(0, -2)}AA`,
      otherKey,
      expired,
      'garbage',
      `${payload}.`
    ]) {
      const res = await request('/geo', {
        headers: { Authorization: `Bearer ${token}` }
      });
      expect(res.status, token).toBe(401);
    }
  });

  it('accepts a valid token', async () => {
    expect((await request('/geo')).status).toBe(200);
  });

  it('is skipped when AUTH_MODE is off', async () => {
    const res = await request('/geo', { auth: false }, { AUTH_MODE: 'off' });
    expect(res.status).toBe(200);
  });

  it('POST /auth/session issues a working token for a solved challenge', async () => {
    const fetchSpy = mockSiteverify({ success: true, hostname: 'localhost' });
    const res = await postSession({ turnstileToken: 'challenge-ok' });
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    const { token, expiresAt } = (await res.json()) as {
      token: string;
      expiresAt: number;
    };
    expect(expiresAt).toBeGreaterThan(Date.now() + 59 * 60_000);
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    fetchSpy.mockRestore();
    const geo = await request('/geo', {
      headers: { Authorization: `Bearer ${token}` }
    });
    expect(geo.status).toBe(200);
  });

  it('POST /auth/session rejects failed challenges and foreign hostnames', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    mockSiteverify({
      success: false,
      'error-codes': ['invalid-input-response']
    });
    expect((await postSession({ turnstileToken: 'bad' })).status).toBe(403);

    vi.restoreAllMocks();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    mockSiteverify({ success: true, hostname: 'evil.example' });
    expect((await postSession({ turnstileToken: 'ok' })).status).toBe(403);
  });

  it('POST /auth/session requires a turnstileToken', async () => {
    expect((await postSession({})).status).toBe(400);
    expect((await postSession('not json')).status).toBe(400);
  });

  it('rate limits POST /auth/session per IP', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const statuses: number[] = [];
    for (let i = 0; i < 11; i++) {
      statuses.push((await postSession({})).status);
    }
    expect(statuses.slice(0, 10).every((s) => s === 400)).toBe(true);
    expect(statuses[10]).toBe(429);
  });
});
