// /auth routes:
//   POST /auth/session  Turnstile token → anonymous session token
//   POST /auth/google   Google ID token → session with email and role, plus
//                       a refresh token
//   POST /auth/refresh  refresh token → new session (role read again)
//   POST /auth/signout  forget a refresh token
// See auth.ts for the token format and accounts.ts for roles.
import { Context, Hono } from 'hono';
import { Env } from '../env';
import { issueSession, Role, verifyTurnstile } from '../auth';
import {
  issueRefreshToken,
  redeemRefreshToken,
  revokeRefreshToken,
  roleFor,
  verifyGoogleIdToken
} from '../accounts';

const NO_STORE = { 'Cache-Control': 'no-store' };

/** A string field of the JSON body, or undefined */
async function bodyField(
  c: Context<{ Bindings: Env }>,
  name: string
): Promise<string | undefined> {
  try {
    // eslint-disable-next-line security/detect-object-injection
    const value = (await c.req.json<Record<string, unknown>>())[name];
    return typeof value === 'string' && value.length > 0 ? value : undefined;
  } catch {
    return undefined;
  }
}

async function sessionFor(env: Env, email: string, role: Role) {
  const { token, session } = await issueSession(env, Date.now(), {
    email,
    role
  });
  return { token, expiresAt: session.exp * 1000 };
}

const session = new Hono<{ Bindings: Env }>();

session.post('/session', async (c) => {
  let turnstileToken: unknown;
  try {
    ({ turnstileToken } = await c.req.json<{ turnstileToken?: unknown }>());
  } catch {
    // fall through to the 400 below
  }
  if (typeof turnstileToken !== 'string' || turnstileToken.length === 0) {
    return c.json({ error: 'Missing turnstileToken' }, 400);
  }

  try {
    const verdict = await verifyTurnstile(
      turnstileToken,
      c.req.header('CF-Connecting-IP'),
      c.env
    );
    if (!verdict.ok) {
      console.warn(`Turnstile rejected: ${verdict.reason}`);
      return c.json({ error: 'Challenge verification failed' }, 403);
    }

    const { token, session: issued } = await issueSession(c.env);
    return c.json({ token, expiresAt: issued.exp * 1000 }, 200, {
      'Cache-Control': 'no-store'
    });
  } catch (err) {
    console.error('POST /auth/session error:', err);
    return c.json({ error: 'Internal server error' }, 500);
  }
});

session.post('/google', async (c) => {
  const credential = await bodyField(c, 'credential');
  if (!credential) return c.json({ error: 'Missing credential' }, 400);
  if (!c.env.GOOGLE_CLIENT_ID) {
    return c.json({ error: 'Google sign-in is not configured' }, 503);
  }
  try {
    const profile = await verifyGoogleIdToken(credential, c.env);
    if (!profile) {
      console.warn('Google sign-in rejected');
      return c.json({ error: 'Sign-in could not be verified' }, 401);
    }
    const role = await roleFor(profile.email, c.env);
    const refreshToken = await issueRefreshToken(c.env, profile.email);
    return c.json(
      {
        ...(await sessionFor(c.env, profile.email, role)),
        refreshToken,
        user: { ...profile, role }
      },
      200,
      NO_STORE
    );
  } catch (err) {
    console.error('POST /auth/google error:', err);
    return c.json({ error: 'Internal server error' }, 500);
  }
});

session.post('/refresh', async (c) => {
  const refreshToken = await bodyField(c, 'refreshToken');
  if (!refreshToken) return c.json({ error: 'Missing refreshToken' }, 400);
  try {
    const email = await redeemRefreshToken(c.env, refreshToken);
    if (!email) {
      return c.json({ error: 'Sign-in has expired' }, 401);
    }
    const role = await roleFor(email, c.env);
    return c.json(
      { ...(await sessionFor(c.env, email, role)), user: { email, role } },
      200,
      NO_STORE
    );
  } catch (err) {
    console.error('POST /auth/refresh error:', err);
    return c.json({ error: 'Internal server error' }, 500);
  }
});

session.post('/signout', async (c) => {
  const refreshToken = await bodyField(c, 'refreshToken');
  if (!refreshToken) return c.json({ error: 'Missing refreshToken' }, 400);
  try {
    await revokeRefreshToken(c.env, refreshToken);
    return c.body(null, 204);
  } catch (err) {
    console.error('POST /auth/signout error:', err);
    return c.json({ error: 'Internal server error' }, 500);
  }
});

export default session;
