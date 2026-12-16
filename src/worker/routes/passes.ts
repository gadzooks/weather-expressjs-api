// GET /passes: WSDOT mountain pass conditions, cached in the edge cache for
// 10 minutes (WSDOT updates a pass every few minutes to hours). One cache
// read, at most one WSDOT fetch and one cache write per request.
import { Hono } from 'hono';
import { Env } from '../env';
import { createEdgeResponseCache } from '../edgeCache';
import { fetchPassConditions } from '../../api/wsdot/passConditionsClient';
import { PassConditionsResponse } from '../../interfaces/passes/PassCondition';

const PASSES_TTL_MINUTES = 10;
const CACHE_KEY = 'passes:wsdot';

const passes = new Hono<{ Bindings: Env }>();

passes.get('/', async (c) => {
  const accessCode = c.env.WSDOT_ACCESS_CODE;
  if (!accessCode) {
    return c.json(
      {
        error: 'Pass conditions are not configured',
        message: 'Set the WSDOT_ACCESS_CODE secret'
      },
      503
    );
  }

  const cache = createEdgeResponseCache({
    origin: new URL(c.req.url).origin,
    version: c.env.CACHE_VERSION || 'v1',
    waitUntil: (p) => c.executionCtx.waitUntil(p)
  });

  try {
    let result = await cache.get<PassConditionsResponse>(CACHE_KEY);
    if (!result) {
      result = {
        passes: await fetchPassConditions(accessCode),
        fetchedAt: new Date().toISOString()
      };
      await cache.set(CACHE_KEY, result, PASSES_TTL_MINUTES / 60);
    }

    c.header('Cache-Control', `private, max-age=${PASSES_TTL_MINUTES * 60}`); // see forecasts.ts
    c.header('Vary', 'Accept-Encoding');
    return c.json({ data: result });
  } catch (err) {
    // The message never holds the access code (it is only in the URL)
    console.error('Pass conditions error:', err);
    return c.json(
      {
        error: 'Failed to fetch pass conditions',
        message: err instanceof Error ? err.message : String(err)
      },
      502
    );
  }
});

export default passes;
