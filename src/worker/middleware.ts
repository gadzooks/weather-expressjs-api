// Worker equivalents of the Express middleware in src/index.ts:
//   cors(corsOptions) -> corsMiddleware   helmet() -> secureHeaders() (in app.ts)
//   express-rate-limit -> rateLimit()     compression -> done by Cloudflare's edge
import { Context, MiddlewareHandler } from 'hono';
import { cors } from 'hono/cors';
import { Env } from './env';
import { parseOriginList } from '../config/originList';
import { bearerToken, Session, verifySession } from './auth';

export type AppEnv = { Bindings: Env; Variables: { session?: Session } };
type Middleware = MiddlewareHandler<AppEnv>;

/**
 * Same policy as src/config/corsConfig.ts. One difference: a disallowed origin
 * gets no CORS headers (the browser blocks it) instead of an Express error.
 */
export const corsMiddleware: Middleware = (c, next) =>
  cors({
    origin: (origin) =>
      parseOriginList(c.env.ALLOWED_ORIGINS).includes(origin) ? origin : null,
    credentials: true,
    allowMethods: ['GET', 'POST'],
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

/** Rate-limit key: the client IP */
export const byIp = (c: Context<AppEnv>) =>
  c.req.header('CF-Connecting-IP') ?? 'unknown';

/** Rate-limit key: the session id if authenticated, else the client IP */
export const bySessionOrIp = (c: Context<AppEnv>) => {
  const session = c.get('session');
  return session ? `sid:${session.sid}` : byIp(c);
};

/**
 * Rate limiting with a Workers Rate Limiting binding (see wrangler.toml).
 * Skipped when the binding is not configured (e.g. in unit tests).
 */
export function rateLimit(
  binding:
    'GLOBAL_RATE_LIMITER' | 'FORECAST_RATE_LIMITER' | 'SESSION_RATE_LIMITER',
  body: Record<string, string>,
  keyOf: (c: Context<AppEnv>) => string = byIp
): Middleware {
  return async (c, next) => {
    // eslint-disable-next-line security/detect-object-injection
    const limiter = c.env[binding];
    if (limiter) {
      const key = keyOf(c);
      const { success } = await limiter.limit({ key });
      if (!success) {
        console.warn(`Rate limit exceeded for ${key} on ${c.req.path}`);
        return c.json(body, 429);
      }
    }
    await next();
  };
}

/**
 * Requires `Authorization: Bearer <session token>` when AUTH_MODE is
 * "required" (see auth.ts). CORS preflights never reach here: the CORS
 * middleware answers OPTIONS first.
 */
export const requireSession: Middleware = async (c, next) => {
  if (c.env.AUTH_MODE !== 'required') {
    return next();
  }
  const token = bearerToken(c.req.header('Authorization'));
  const session = token ? await verifySession(token, c.env) : null;
  if (!session) {
    return c.json(
      {
        error: 'unauthorized',
        message: 'A valid session token is required (POST /auth/session)'
      },
      401
    );
  }
  c.set('session', session);
  await next();
};
