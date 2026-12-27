// Google sign-in, roles, refresh tokens and the allow-list (accounts.ts,
// routes/session.ts, routes/admin.ts). Google is mocked: the tests make their
// own RSA key, publish it as the JWKS and sign ID tokens with it.
import {
  createExecutionContext,
  env,
  waitOnExecutionContext
} from 'cloudflare:test';
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi
} from 'vitest';
import app from './app';
import { issueSession, Role, toBase64Url } from './auth';
import {
  addMember,
  GOOGLE_JWKS_URL,
  issueRefreshToken,
  redeemRefreshToken,
  removeMember,
  resetGoogleKeys,
  verifyGoogleIdToken
} from './accounts';
import { Env } from './env';

const CLIENT_ID = 'test-client.apps.googleusercontent.com';
const KID = 'test-key-1';

let keys: CryptoKeyPair;
let publicJwk: JsonWebKey;
let ip = 0;
// Each test gets its own member emails: KV outlives a test
let run = 0;
const memberEmail = () => `member-${run}@example.com`;

beforeAll(async () => {
  keys = (await crypto.subtle.generateKey(
    {
      name: 'RSASSA-PKCS1-v1_5',
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: 'SHA-256'
    },
    true,
    ['sign', 'verify']
  )) as CryptoKeyPair;
  publicJwk = (await crypto.subtle.exportKey(
    'jwk',
    keys.publicKey
  )) as JsonWebKey;
});

beforeEach(() => {
  ip++;
  run++;
  resetGoogleKeys();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

const encodeJson = (value: object) =>
  toBase64Url(new TextEncoder().encode(JSON.stringify(value)));

async function googleToken(
  claims: Record<string, unknown> = {},
  { kid = KID, key = keys.privateKey } = {}
): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const header = encodeJson({ alg: 'RS256', kid, typ: 'JWT' });
  const payload = encodeJson({
    iss: 'https://accounts.google.com',
    aud: CLIENT_ID,
    sub: '1234567890',
    email: memberEmail(),
    email_verified: true,
    name: 'Test Person',
    iat: now,
    exp: now + 3600,
    ...claims
  });
  const signature = await crypto.subtle.sign(
    'RSASSA-PKCS1-v1_5',
    key,
    new TextEncoder().encode(`${header}.${payload}`)
  );
  return `${header}.${payload}.${toBase64Url(new Uint8Array(signature))}`;
}

// Google's keys; anything else fetched is a test bug
function mockGoogleKeys() {
  return vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = String(input instanceof Request ? input.url : input);
    expect(url).toBe(GOOGLE_JWKS_URL);
    return Response.json(
      { keys: [{ ...publicJwk, kid: KID, alg: 'RS256', use: 'sig' }] },
      { headers: { 'Cache-Control': 'public, max-age=20000' } }
    );
  });
}

async function request(
  path: string,
  init: RequestInit = {},
  envOverrides: Partial<Env> = {}
) {
  const headers = new Headers(init.headers);
  headers.set('CF-Connecting-IP', `10.1.0.${ip}`);
  const ctx = createExecutionContext();
  const res = await app.request(
    `https://weather.test${path}`,
    { ...init, headers },
    { ...env, ...envOverrides },
    ctx
  );
  await waitOnExecutionContext(ctx);
  return res;
}

const post = (path: string, body: unknown, envOverrides?: Partial<Env>) =>
  request(
    path,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    },
    envOverrides
  );

async function bearer(role?: Role, email = 'someone@example.com') {
  const { token } = await issueSession(
    env as Env,
    Date.now(),
    role ? { email, role } : undefined
  );
  return { Authorization: `Bearer ${token}` };
}

interface SignInBody {
  token: string;
  expiresAt: number;
  refreshToken: string;
  user: { email: string; name?: string; role: Role };
}

describe('verifyGoogleIdToken', () => {
  it('accepts a valid token and lower-cases the email', async () => {
    mockGoogleKeys();
    const profile = await verifyGoogleIdToken(
      await googleToken({ email: 'Mixed@Example.COM' }),
      env as Env
    );
    expect(profile).toEqual({
      email: 'mixed@example.com',
      name: 'Test Person',
      picture: undefined
    });
  });

  it.each([
    ['another client', { aud: 'other.apps.googleusercontent.com' }],
    ['another issuer', { iss: 'https://evil.example' }],
    ['an expired token', { exp: Math.floor(Date.now() / 1000) - 3600 }],
    ['a token from the future', { iat: Math.floor(Date.now() / 1000) + 3600 }],
    ['an unverified email', { email_verified: false }],
    ['no email', { email: undefined }]
  ])('rejects %s', async (_, claims) => {
    mockGoogleKeys();
    expect(
      await verifyGoogleIdToken(await googleToken(claims), env as Env)
    ).toBeNull();
  });

  it('rejects a token signed with another key, and refetches keys once', async () => {
    const fetchSpy = mockGoogleKeys();
    const other = (await crypto.subtle.generateKey(
      {
        name: 'RSASSA-PKCS1-v1_5',
        modulusLength: 2048,
        publicExponent: new Uint8Array([1, 0, 1]),
        hash: 'SHA-256'
      },
      true,
      ['sign', 'verify']
    )) as CryptoKeyPair;
    expect(
      await verifyGoogleIdToken(
        await googleToken({}, { key: other.privateKey }),
        env as Env
      )
    ).toBeNull();
    expect(
      await verifyGoogleIdToken(
        await googleToken({}, { kid: 'unknown' }),
        env as Env
      )
    ).toBeNull();
    // First call fetched, the unknown kid fetched again
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it('rejects malformed tokens without fetching', async () => {
    const fetchSpy = mockGoogleKeys();
    for (const token of ['garbage', 'a.b', 'a.b.c', '..']) {
      expect(await verifyGoogleIdToken(token, env as Env), token).toBeNull();
    }
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe('POST /auth/google', () => {
  it('gives an allow-listed email the user role and a refresh token', async () => {
    await addMember(env as Env, memberEmail(), 'admin@example.com');
    mockGoogleKeys();
    const res = await post('/auth/google', {
      credential: await googleToken()
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    const body = (await res.json()) as SignInBody;
    expect(body.user).toMatchObject({ email: memberEmail(), role: 'user' });
    expect(body.refreshToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(body.expiresAt).toBeGreaterThan(Date.now());

    // The session works like any other
    vi.restoreAllMocks();
    const geo = await request('/geo', {
      headers: { Authorization: `Bearer ${body.token}` }
    });
    expect(geo.status).toBe(200);
  });

  it('makes ADMIN_EMAILS admins, whatever their case', async () => {
    mockGoogleKeys();
    const res = await post('/auth/google', {
      credential: await googleToken({ email: 'admin@EXAMPLE.com' })
    });
    expect(((await res.json()) as SignInBody).user.role).toBe('admin');
  });

  it('gives anyone else the role none', async () => {
    mockGoogleKeys();
    const res = await post('/auth/google', {
      credential: await googleToken({ email: 'stranger@example.com' })
    });
    expect(res.status).toBe(200);
    expect(((await res.json()) as SignInBody).user.role).toBe('none');
  });

  it('401s for a token that does not verify', async () => {
    mockGoogleKeys();
    const res = await post('/auth/google', {
      credential: await googleToken({ aud: 'someone-else' })
    });
    expect(res.status).toBe(401);
  });

  it('400s without a credential, 503s when not configured', async () => {
    expect((await post('/auth/google', {})).status).toBe(400);
    expect(
      (
        await post(
          '/auth/google',
          { credential: 'x' },
          { GOOGLE_CLIENT_ID: '' }
        )
      ).status
    ).toBe(503);
  });
});

describe('POST /auth/refresh and /auth/signout', () => {
  it('issues a new session with the role read again', async () => {
    await addMember(env as Env, memberEmail(), 'admin@example.com');
    const refreshToken = await issueRefreshToken(env as Env, memberEmail());

    const first = await post('/auth/refresh', { refreshToken });
    expect(first.status).toBe(200);
    expect(((await first.json()) as SignInBody).user).toEqual({
      email: memberEmail(),
      role: 'user'
    });

    // Removed from the allow-list: still signed in, no longer a member
    await removeMember(env as Env, memberEmail());
    const second = await post('/auth/refresh', { refreshToken });
    expect(((await second.json()) as SignInBody).user.role).toBe('none');
  });

  it('401s for an unknown or signed-out token', async () => {
    const refreshToken = await issueRefreshToken(env as Env, memberEmail());
    expect((await post('/auth/signout', { refreshToken })).status).toBe(204);
    expect((await post('/auth/refresh', { refreshToken })).status).toBe(401);
    expect(
      (await post('/auth/refresh', { refreshToken: 'x'.repeat(43) })).status
    ).toBe(401);
    expect(
      (await post('/auth/refresh', { refreshToken: 'short' })).status
    ).toBe(401);
    expect((await post('/auth/refresh', {})).status).toBe(400);
    expect((await post('/auth/signout', {})).status).toBe(400);
  });

  it('starts a refresh token’s 90 days again after 30', async () => {
    const t0 = Date.now();
    const token = await issueRefreshToken(env as Env, memberEmail(), t0);
    const put = vi.spyOn(env.ACCOUNTS!, 'put');
    expect(await redeemRefreshToken(env as Env, token, t0 + 86400_000)).toBe(
      memberEmail()
    );
    expect(put).not.toHaveBeenCalled();
    expect(
      await redeemRefreshToken(env as Env, token, t0 + 31 * 86400_000)
    ).toBe(memberEmail());
    expect(put).toHaveBeenCalledTimes(1);
  });
});

describe('roles on routes', () => {
  const tripReports = '/api/wta/reports?region=abc';
  const gated: Partial<Env> = { TRIP_REPORTS_ROLE: 'user' };

  // WTA itself is mocked away: only the gate's answer matters here
  const status = async (headers: HeadersInit, envOverrides?: Partial<Env>) => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response('<html></html>', { status: 200 })
    );
    vi.spyOn(console, 'error').mockImplementation(() => {});
    return (await request(tripReports, { headers }, envOverrides)).status;
  };

  it('trip reports are open to any session while TRIP_REPORTS_ROLE is unset', async () => {
    expect(await status(await bearer())).not.toBe(403);
  });

  it('trip reports need a member once TRIP_REPORTS_ROLE is "user"', async () => {
    expect(await status(await bearer(), gated)).toBe(403);
    expect(await status(await bearer('none'), gated)).toBe(403);
    expect(await status(await bearer('user'), gated)).not.toBe(403);
    expect(await status(await bearer('admin'), gated)).not.toBe(403);
  });

  it('only admins clear the cache', async () => {
    for (const role of [undefined, 'none', 'user'] as const) {
      const res = await request('/forecasts/clear', {
        method: 'POST',
        headers: await bearer(role)
      });
      expect(res.status, String(role)).toBe(403);
      expect(await res.json()).toMatchObject({ error: 'forbidden' });
    }
  });

  it('rejects a session token claiming an unknown role', async () => {
    const forged = await issueSession(env as Env, Date.now(), {
      email: 'x@example.com',
      role: 'owner' as Role
    });
    const res = await request('/geo', {
      headers: { Authorization: `Bearer ${forged.token}` }
    });
    expect(res.status).toBe(401);
  });
});

describe('/admin/users', () => {
  it('admins add, list and remove members', async () => {
    const admin = await bearer('admin', 'admin@example.com');
    const email = memberEmail();

    const added = await request(
      `/admin/users/${encodeURIComponent(email.toUpperCase())}`,
      {
        method: 'PUT',
        headers: admin
      }
    );
    expect(added.status).toBe(200);
    expect(await added.json()).toMatchObject({
      data: { member: { email, addedBy: 'admin@example.com' } }
    });

    const list = (await (
      await request('/admin/users', { headers: admin })
    ).json()) as {
      data: { members: { email: string }[]; admins: string[] };
    };
    expect(list.data.members.map((m) => m.email)).toContain(email);
    expect(list.data.admins).toEqual([
      'admin@example.com',
      'second-admin@example.com'
    ]);

    const removed = await request(`/admin/users/${encodeURIComponent(email)}`, {
      method: 'DELETE',
      headers: admin
    });
    expect(removed.status).toBe(204);
    expect(await env.ACCOUNTS!.get(`user:${email}`)).toBeNull();
  });

  it('400s for something that is not an email', async () => {
    const res = await request('/admin/users/not-an-email', {
      method: 'PUT',
      headers: await bearer('admin')
    });
    expect(res.status).toBe(400);
  });

  it('is for admins only', async () => {
    expect(
      (await request('/admin/users', { headers: await bearer('user') })).status
    ).toBe(403);
    expect((await request('/admin/users')).status).toBe(401);
  });

  it('allows PUT and DELETE from the app (CORS)', async () => {
    const res = await request('/admin/users/a@example.com', {
      method: 'OPTIONS',
      headers: {
        Origin: 'http://localhost:3000',
        'Access-Control-Request-Method': 'DELETE',
        'Access-Control-Request-Headers': 'Authorization'
      }
    });
    expect(res.status).toBe(204);
    expect(res.headers.get('Access-Control-Allow-Methods')).toContain('DELETE');
  });
});
