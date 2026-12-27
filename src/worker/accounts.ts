// accounts.ts
// Google sign-in, roles and the allow-list (Web Crypto and KV only).
//
// - The web app gets an ID token from Google ("Sign in with Google") and
//   POSTs it to /auth/google. verifyGoogleIdToken checks Google's RS256
//   signature against its published keys, the audience (our client id), the
//   issuer, the expiry and that the email is verified.
// - roleFor: "admin" if the email is in ADMIN_EMAILS (a secret), "user" if
//   it is on the allow-list in KV (`user:<email>`), else "none".
// - A refresh token (`refresh:<random id>` → email in KV) gets a new session
//   without signing in again; the role is read again each time, so removing
//   someone takes effect when their session expires (SESSION_TTL_MINUTES).

import { Env } from './env';
import { fromBase64Url, Role, toBase64Url } from './auth';

export const GOOGLE_JWKS_URL = 'https://www.googleapis.com/oauth2/v3/certs';
const GOOGLE_ISSUERS = ['accounts.google.com', 'https://accounts.google.com'];
/** Clock skew allowed on Google's exp and iat */
const SKEW_SECONDS = 60;

export const REFRESH_TTL_SECONDS = 90 * 24 * 3600;
/** A refresh token older than this gets its 90 days started again on use */
const REFRESH_RENEW_AFTER_MS = 30 * 24 * 3600_000;

const USER_PREFIX = 'user:';
const REFRESH_PREFIX = 'refresh:';

export interface GoogleProfile {
  email: string;
  name?: string;
  picture?: string;
}

interface Jwk {
  kid: string;
  kty: string;
  alg?: string;
  n: string;
  e: string;
}

// Google's keys, kept for as long as its Cache-Control says (in memory, per
// isolate). A token signed with a key we don't have refetches once.
let jwksCache: { keys: Jwk[]; expiresAt: number } | null = null;

/** For tests: forget the cached keys */
export function resetGoogleKeys(): void {
  jwksCache = null;
}

async function googleKeys(now: number, force = false): Promise<Jwk[]> {
  if (!force && jwksCache && jwksCache.expiresAt > now) return jwksCache.keys;
  const res = await fetch(GOOGLE_JWKS_URL);
  if (!res.ok) throw new Error(`Google keys: HTTP ${res.status}`);
  const { keys } = (await res.json()) as { keys: Jwk[] };
  const maxAge = /max-age=(\d+)/.exec(res.headers.get('Cache-Control') ?? '');
  jwksCache = {
    keys,
    expiresAt: now + (maxAge ? Number(maxAge[1]) * 1000 : 3600_000)
  };
  return keys;
}

const decoder = new TextDecoder();

function decodePart<T>(part: string): T {
  return JSON.parse(decoder.decode(fromBase64Url(part))) as T;
}

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

// Loose on purpose: Google has already verified the address; this only keeps
// junk out of the allow-list
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function isEmail(value: string): boolean {
  return value.length <= 254 && EMAIL_PATTERN.test(value);
}

/**
 * The verified profile in a Google ID token, or null for any token that is
 * malformed, forged, for another client, expired or has an unverified
 * email. Throws only when Google's keys can't be fetched.
 */
export async function verifyGoogleIdToken(
  idToken: string,
  env: Env,
  now: number = Date.now()
): Promise<GoogleProfile | null> {
  if (!env.GOOGLE_CLIENT_ID) {
    throw new Error('GOOGLE_CLIENT_ID is not configured');
  }
  const parts = idToken.split('.');
  if (parts.length !== 3) return null;
  const [headerPart, payloadPart, signaturePart] = parts;

  let header: { alg?: string; kid?: string };
  let payload: {
    iss?: string;
    aud?: string;
    exp?: number;
    iat?: number;
    email?: string;
    email_verified?: boolean | string;
    name?: string;
    picture?: string;
  };
  let signature: Uint8Array;
  try {
    header = decodePart(headerPart);
    payload = decodePart(payloadPart);
    signature = fromBase64Url(signaturePart);
  } catch {
    return null;
  }
  if (header.alg !== 'RS256' || !header.kid) return null;

  let jwk = (await googleKeys(now)).find((k) => k.kid === header.kid);
  if (!jwk) {
    jwk = (await googleKeys(now, true)).find((k) => k.kid === header.kid);
  }
  if (!jwk) return null;

  const key = await crypto.subtle.importKey(
    'jwk',
    { kty: jwk.kty, n: jwk.n, e: jwk.e, alg: 'RS256', ext: true },
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['verify']
  );
  const valid = await crypto.subtle.verify(
    'RSASSA-PKCS1-v1_5',
    key,
    signature,
    new TextEncoder().encode(`${headerPart}.${payloadPart}`)
  );
  if (!valid) return null;

  const seconds = now / 1000;
  if (
    !GOOGLE_ISSUERS.includes(payload.iss ?? '') ||
    payload.aud !== env.GOOGLE_CLIENT_ID ||
    typeof payload.exp !== 'number' ||
    payload.exp + SKEW_SECONDS < seconds ||
    (typeof payload.iat === 'number' && payload.iat - SKEW_SECONDS > seconds)
  ) {
    return null;
  }
  // Google sends a boolean; older tokens had the string "true"
  const verified =
    payload.email_verified === true || payload.email_verified === 'true';
  if (!payload.email || !verified) return null;

  return {
    email: normalizeEmail(payload.email),
    name: payload.name,
    picture: payload.picture
  };
}

export function adminEmails(env: Env): string[] {
  return (env.ADMIN_EMAILS ?? '')
    .split(',')
    .map(normalizeEmail)
    .filter(Boolean);
}

function accounts(env: Env): KVNamespace {
  if (!env.ACCOUNTS) throw new Error('ACCOUNTS KV is not configured');
  return env.ACCOUNTS;
}

export async function roleFor(email: string, env: Env): Promise<Role> {
  const normalized = normalizeEmail(email);
  if (adminEmails(env).includes(normalized)) return 'admin';
  const listed = await accounts(env).get(USER_PREFIX + normalized);
  return listed === null ? 'none' : 'user';
}

/** True when `role` may do what `needed` may */
export function hasRole(role: Role | undefined, needed: Role): boolean {
  if (needed === 'none') return true;
  if (needed === 'user') return role === 'user' || role === 'admin';
  return role === 'admin';
}

// ---- Allow-list ----

export interface Member {
  email: string;
  addedBy: string;
  addedAt: string;
}

type MemberMeta = Omit<Member, 'email'>;

export async function listMembers(env: Env): Promise<Member[]> {
  const members: Member[] = [];
  let cursor: string | undefined;
  do {
    const page = await accounts(env).list<MemberMeta>({
      prefix: USER_PREFIX,
      cursor
    });
    for (const key of page.keys) {
      members.push({
        email: key.name.slice(USER_PREFIX.length),
        addedBy: key.metadata?.addedBy ?? '',
        addedAt: key.metadata?.addedAt ?? ''
      });
    }
    cursor = page.list_complete ? undefined : page.cursor;
  } while (cursor);
  return members.sort((a, b) => a.email.localeCompare(b.email));
}

export async function addMember(
  env: Env,
  email: string,
  addedBy: string,
  now: number = Date.now()
): Promise<Member> {
  const member: Member = {
    email: normalizeEmail(email),
    addedBy,
    addedAt: new Date(now).toISOString()
  };
  const meta: MemberMeta = { addedBy: member.addedBy, addedAt: member.addedAt };
  // The value repeats the metadata, so a get alone is enough too
  await accounts(env).put(USER_PREFIX + member.email, JSON.stringify(meta), {
    metadata: meta
  });
  return member;
}

export async function removeMember(env: Env, email: string): Promise<void> {
  await accounts(env).delete(USER_PREFIX + normalizeEmail(email));
}

// ---- Refresh tokens ----

interface RefreshRecord {
  email: string;
  /** Milliseconds since the epoch */
  createdAt: number;
}

export async function issueRefreshToken(
  env: Env,
  email: string,
  now: number = Date.now()
): Promise<string> {
  const token = toBase64Url(crypto.getRandomValues(new Uint8Array(32)));
  const record: RefreshRecord = {
    email: normalizeEmail(email),
    createdAt: now
  };
  await accounts(env).put(REFRESH_PREFIX + token, JSON.stringify(record), {
    expirationTtl: REFRESH_TTL_SECONDS
  });
  return token;
}

// Tokens are 32 random bytes in base64url: 43 characters
const REFRESH_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

/** The email a refresh token belongs to, or null if unknown or expired */
export async function redeemRefreshToken(
  env: Env,
  token: string,
  now: number = Date.now()
): Promise<string | null> {
  if (!REFRESH_TOKEN_PATTERN.test(token)) return null;
  const record = await accounts(env).get<RefreshRecord>(
    REFRESH_PREFIX + token,
    'json'
  );
  if (!record) return null;
  if (now - record.createdAt > REFRESH_RENEW_AFTER_MS) {
    const renewed: RefreshRecord = { email: record.email, createdAt: now };
    await accounts(env).put(REFRESH_PREFIX + token, JSON.stringify(renewed), {
      expirationTtl: REFRESH_TTL_SECONDS
    });
  }
  return record.email;
}

export async function revokeRefreshToken(
  env: Env,
  token: string
): Promise<void> {
  if (!REFRESH_TOKEN_PATTERN.test(token)) return;
  await accounts(env).delete(REFRESH_PREFIX + token);
}
