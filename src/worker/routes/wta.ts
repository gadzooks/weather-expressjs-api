// WTA trip report routes, cached in the edge cache.
import { Hono } from 'hono';
import { Env } from '../env';
import { createEdgeResponseCache } from '../edgeCache';
import { fetchTripReports, getWtaCacheKey } from '../../api/wta/wtaClient';
import { addStoredTrails, MAX_IDS, trailsFor } from '../wtaTrails';
import { isReportId } from '../../api/wta/wtaTrails';
import {
  TripReportResponse,
  WtaQueryParams
} from '../../interfaces/wta/TripReport';

const WTA_TTL_HOURS = 0.5; // matches the route's 30-minute Cache-Control

const wta = new Hono<{ Bindings: Env }>();

wta.get('/reports', async (c) => {
  try {
    const { region, subregion, page } = c.req.query();
    if (!region) {
      return c.json({ error: 'Missing required parameter: region' }, 400);
    }

    const params: WtaQueryParams = {
      region,
      subregion: subregion || undefined,
      page: page ? parseInt(page, 10) : 1
    };

    const cache = createEdgeResponseCache({
      origin: new URL(c.req.url).origin,
      version: c.env.CACHE_VERSION || 'v1',
      waitUntil: (p) => c.executionCtx.waitUntil(p)
    });
    const key = getWtaCacheKey(params);

    let result = await cache.get<TripReportResponse>(key);
    if (!result) {
      result = await fetchTripReports(params);
      await cache.set(key, result, WTA_TTL_HOURS);
    }
    // Each report's trails KV already has (the listing above is cached
    // without); the app asks /trails for the rest
    if (c.env.WTA) {
      result = {
        ...result,
        reports: await addStoredTrails(result.reports, c.env.WTA)
      };
    }

    c.header('Cache-Control', 'private, max-age=1800'); // see forecasts.ts
    c.header('Vary', 'Accept-Encoding');
    return c.json({ data: result });
  } catch (err) {
    console.error('WTA reports error:', err);
    return c.json(
      {
        error: 'Failed to fetch trip reports',
        message: err instanceof Error ? err.message : String(err)
      },
      500
    );
  }
});

// The trails of up to MAX_IDS reports (?ids=a,b): what WTA's "Trails Hiked"
// names, with each hike's trailhead, high point and gain. Looked up from WTA
// and kept in KV (../wtaTrails). A report that couldn't be read is left out.
wta.get('/trails', async (c) => {
  const ids = (c.req.query('ids') || '').split(',').filter(Boolean);
  if (ids.length === 0 || ids.length > MAX_IDS || !ids.every(isReportId)) {
    return c.json(
      { error: `ids: 1 to ${MAX_IDS} trip report ids, comma separated` },
      400
    );
  }
  const trails = c.env.WTA ? await trailsFor(ids, c.env.WTA) : {};
  // Reports left out may be there next time
  c.header('Cache-Control', 'no-store');
  return c.json({ data: { trails } });
});

// The Cache API cannot list keys, so entries cannot be enumerated and
// cleared. They expire after 30 minutes.
wta.get('/clear', (c) =>
  c.json({
    success: true,
    message:
      'WTA edge cache entries expire after 30 minutes. Bump CACHE_VERSION to invalidate globally.',
    keysCleared: 0
  })
);

export default wta;
