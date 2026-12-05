// Worker equivalents of the Express middleware in src/index.ts:
//   cors(corsOptions) -> corsMiddleware   helmet() -> secureHeaders() (in app.ts)
//   express-rate-limit -> rateLimit()     compression -> done by Cloudflare's edge
import { MiddlewareHandler } from 'hono';
import { cors } from 'hono/cors';
import { Env } from './env';
import { parseOriginList } from '../config/originList';

type Middleware = MiddlewareHandler<{ Bindings: Env }>;

/**
 * Same policy as src/config/corsConfig.ts. One difference: a disallowed origin
 * gets no CORS headers (the browser blocks it) instead of an Express error.
 */
export const corsMiddleware: Middleware = (c, next) =>
  cors({
    origin: (origin) =>
      parseOriginList(c.env.ALLOWED_ORIGINS).includes(origin) ? origin : null,
    credentials: true,
    allowMethods: ['GET'],
    allowHeaders: [
      'Content-Type',
      'Authorization',
      'X-Amz-Date',
      'X-Api-Key',
      'X-Amz-Security-Token'
    ],
    exposeHeaders: ['Cache-Control', 'Vary'],
    maxAge: 86400
  })(c, next);

/**
 * Per-IP rate limiting with a Workers Rate Limiting binding (see wrangler.toml).
 * Skipped when the binding is not configured (e.g. in unit tests).
 */
export function rateLimit(
  binding: 'GLOBAL_RATE_LIMITER' | 'FORECAST_RATE_LIMITER',
  body: Record<string, string>
): Middleware {
  return async (c, next) => {
    // eslint-disable-next-line security/detect-object-injection
    const limiter = c.env[binding];
    if (limiter) {
      const key = c.req.header('CF-Connecting-IP') ?? 'unknown';
      const { success } = await limiter.limit({ key });
      if (!success) {
        console.warn(`Rate limit exceeded for IP: ${key} on ${c.req.path}`);
        return c.json(body, 429);
      }
    }
    await next();
  };
}
