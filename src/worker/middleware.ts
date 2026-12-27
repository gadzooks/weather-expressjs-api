// Worker middleware: CORS, rate limits and session auth. Security headers come
// from Hono's secureHeaders() (in app.ts); compression is done by Cloudflare.
import { Context, MiddlewareHandler } from 'hono';
import { cors } from 'hono/cors';
import { Env } from './env';
import { parseOriginList } from '../config/originList';
import { bearerToken, Role, Session, verifySession } from './auth';
import { hasRole } from './accounts';

export type AppEnv = { Bindings: Env; Variables: { session?: Session } };
type Middleware = MiddlewareHandler<AppEnv>;

/**
 * Only ALLOWED_ORIGINS get CORS headers; for any other origin the browser
 * blocks the response.
 */
export const corsMiddleware: Middleware = (c, next) =>
  cors({
    origin: (origin) =>
      parseOriginList(c.env.ALLOWED_ORIGINS).includes(origin) ? origin : null,
    credentials: true,
    allowMethods: ['GET', 'POST', 'PUT', 'DELETE'],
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

/**
 * Requires a session whose role reaches `needed` (admin > user), after
 * requireSession. `needed` may be a function of the env, for a role set in
 * wrangler.toml; it returning undefined or "" lets every session through.
 */
export function requireRole(
  needed: Role | ((env: Env) => string | undefined)
): Middleware {
  return async (c, next) => {
    const role = typeof needed === 'function' ? needed(c.env) : needed;
    if (!role || c.env.AUTH_MODE !== 'required') return next();
    if (!hasRole(c.get('session')?.role, role as Role)) {
      return c.json(
        {
          error: 'forbidden',
          message:
            role === 'admin'
              ? 'Only an admin can do this'
              : 'Sign in with an account that has access'
        },
        403
      );
    }
    await next();
  };
}
