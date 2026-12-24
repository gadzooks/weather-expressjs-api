// WTA trip report routes, cached in the edge cache.
import { Hono } from 'hono';
import { Env } from '../env';
import { createEdgeResponseCache } from '../edgeCache';
import { fetchTripReports, getWtaCacheKey } from '../../api/wta/wtaClient';
import { addTrails } from '../wtaTrails';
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
    // Each report's trails, from KV (the listing above is cached without)
    if (c.env.WTA) {
      result = {
        ...result,
        reports: await addTrails(result.reports, c.env.WTA, (p) =>
          c.executionCtx.waitUntil(p)
        )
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
