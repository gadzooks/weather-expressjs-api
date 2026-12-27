// auth.ts
// Session auth for browser clients (Web Crypto only, no dependencies).
//
// Flow: the website runs an invisible Cloudflare Turnstile challenge and
// POSTs the token to /auth/session. We verify it with Cloudflare, then issue a
// short-lived session token signed with HMAC-SHA256:
//
//   base64url(JSON {sid, exp[, email, role]}) + "." + base64url(HMAC(payload))
//
// A session from Google sign-in (routes/session.ts, accounts.ts) also
// carries the person's email and role; a Turnstile session has neither and
// counts as anonymous.
//
// The client sends it as `Authorization: Bearer <token>`. Nothing is stored
// server side: any Worker instance can verify a token with the signing key.

import { Env } from './env';
import { parseOriginList } from '../config/originList';

export const TURNSTILE_VERIFY_URL =
  'https://challenges.cloudflare.com/turnstile/v0/siteverify';
const DEFAULT_TTL_MINUTES = 60;

/** admin > user > none (signed in, not on the allow-list) */
export type Role = 'admin' | 'user' | 'none';
export const ROLES: readonly Role[] = ['admin', 'user', 'none'];

export interface Session {
  /** Random session id; also the per-session rate-limit key */
  sid: string;
  /** Expiry, seconds since the epoch */
  exp: number;
  /** Signed in with Google: the verified, lower-cased email */
  email?: string;
  role?: Role;
}

/** The signed-in person a session is issued for */
export interface SessionUser {
  email: string;
  role: Role;
}

const encoder = new TextEncoder();

export function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary)
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

export function fromBase64Url(value: string): Uint8Array {
  const base64 = value.replace(/-/g, '+').replace(/_/g, '/');
  const binary = atob(base64 + '='.repeat((4 - (base64.length % 4)) % 4));
  return Uint8Array.from(binary, (ch) => ch.charCodeAt(0));
}

function signingKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign', 'verify']
  );
}

function requireSigningSecret(env: Env): string {
  if (!env.SESSION_SIGNING_KEY) {
    throw new Error('SESSION_SIGNING_KEY is not configured');
  }
  return env.SESSION_SIGNING_KEY;
}

export function sessionTtlSeconds(env: Env): number {
  const minutes = parseInt(env.SESSION_TTL_MINUTES || '', 10);
  return (minutes > 0 ? minutes : DEFAULT_TTL_MINUTES) * 60;
}

/** Creates a signed session token. `now` is in milliseconds (for tests). */
export async function issueSession(
  env: Env,
  now: number = Date.now(),
  user?: SessionUser
): Promise<{ token: string; session: Session }> {
  const session: Session = {
    sid: crypto.randomUUID(),
    exp: Math.floor(now / 1000) + sessionTtlSeconds(env),
    ...(user ? { email: user.email, role: user.role } : {})
  };
  const payload = toBase64Url(encoder.encode(JSON.stringify(session)));
  const key = await signingKey(requireSigningSecret(env));
  const signature = await crypto.subtle.sign(
    'HMAC',
    key,
    encoder.encode(payload)
  );
  return {
    token: `${payload}.${toBase64Url(new Uint8Array(signature))}`,
    session
  };
}

/**
 * Returns the session if the token's signature is valid and it has not
 * expired; otherwise null. Never throws on malformed input.
 */
export async function verifySession(
  token: string,
  env: Env,
  now: number = Date.now()
): Promise<Session | null> {
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [payload, signature] = parts;
  try {
    const key = await signingKey(requireSigningSecret(env));
    // crypto.subtle.verify compares in constant time
    const valid = await crypto.subtle.verify(
      'HMAC',
      key,
      fromBase64Url(signature),
      encoder.encode(payload)
    );
    if (!valid) return null;
    const session = JSON.parse(
      new TextDecoder().decode(fromBase64Url(payload))
    ) as Session;
    if (typeof session.sid !== 'string' || typeof session.exp !== 'number') {
      return null;
    }
    if (
      (session.email !== undefined && typeof session.email !== 'string') ||
      (session.role !== undefined && !ROLES.includes(session.role))
    ) {
      return null;
    }
    return session.exp > now / 1000 ? session : null;
  } catch {
    return null;
  }
}

/** The bearer token from an Authorization header, if any. */
export function bearerToken(header: string | undefined): string | null {
  const match = /^Bearer\s+(\S+)$/i.exec(header ?? '');
  return match ? match[1] : null;
}

/**
 * Hostnames a Turnstile challenge may be solved on: TURNSTILE_HOSTNAMES if
 * set, else the hostnames of ALLOWED_ORIGINS.
 */
export function allowedHostnames(env: Env): string[] {
  if (env.TURNSTILE_HOSTNAMES) {
    return parseOriginList(env.TURNSTILE_HOSTNAMES);
  }
  return parseOriginList(env.ALLOWED_ORIGINS).flatMap((origin) => {
    try {
      return [new URL(origin).hostname];
    } catch {
      return [];
    }
  });
}

export type TurnstileResult = { ok: true } | { ok: false; reason: string };

/**
 * Verifies a Turnstile token with Cloudflare (one subrequest). The challenge
 * must have been solved on one of our own sites (hostname check).
 */
export async function verifyTurnstile(
  turnstileToken: string,
  remoteIp: string | undefined,
  env: Env
): Promise<TurnstileResult> {
  if (!env.TURNSTILE_SECRET_KEY) {
    throw new Error('TURNSTILE_SECRET_KEY is not configured');
  }
  const form = new FormData();
  form.append('secret', env.TURNSTILE_SECRET_KEY);
  form.append('response', turnstileToken);
  if (remoteIp) form.append('remoteip', remoteIp);

  const res = await fetch(TURNSTILE_VERIFY_URL, { method: 'POST', body: form });
  if (!res.ok) {
    return { ok: false, reason: `siteverify HTTP ${res.status}` };
  }
  const result = (await res.json()) as {
    success: boolean;
    hostname?: string;
    'error-codes'?: string[];
  };
  if (!result.success) {
    return {
      ok: false,
      reason: (result['error-codes'] ?? []).join(',') || 'challenge failed'
    };
  }
  if (!result.hostname || !allowedHostnames(env).includes(result.hostname)) {
    return { ok: false, reason: `hostname not allowed: ${result.hostname}` };
  }
  return { ok: true };
}
