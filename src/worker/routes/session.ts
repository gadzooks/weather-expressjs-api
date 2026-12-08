// POST /auth/session: exchange a Turnstile token for a session token.
// See auth.ts for the token format.
import { Hono } from 'hono';
import { Env } from '../env';
import { issueSession, verifyTurnstile } from '../auth';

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

export default session;
