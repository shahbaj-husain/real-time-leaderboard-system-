import crypto from 'crypto';

/**
 * A small, dependency-free stand-in for a signed JWT (HS256). It
 * produces the same three-part, base64url, HMAC-signed shape as the
 * `jsonwebtoken` package would, so swapping to that library later is a
 * drop-in change. See the README section "On the hand-rolled auth
 * token" for why this project doesn't use `jsonwebtoken` directly.
 */
const SECRET = process.env.AUTH_SECRET || 'dev-secret-change-me-in-production';
const DEFAULT_TTL_SECONDS = 60 * 60 * 24; // 24h

export interface TokenPayload {
  sub: string; // user id
  username: string;
  iat: number;
  exp: number;
}

function base64url(input: string): string {
  return Buffer.from(input).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64urlDecode(input: string): Buffer {
  const padded = input.replace(/-/g, '+').replace(/_/g, '/');
  return Buffer.from(padded, 'base64');
}

function sign(headerAndPayload: string): string {
  return crypto
    .createHmac('sha256', SECRET)
    .update(headerAndPayload)
    .digest('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

export function issueToken(userId: string, username: string, ttlSeconds = DEFAULT_TTL_SECONDS): string {
  const header = { alg: 'HS256', typ: 'JWT' };
  const now = Math.floor(Date.now() / 1000);
  const payload: TokenPayload = { sub: userId, username, iat: now, exp: now + ttlSeconds };
  const headerPart = base64url(JSON.stringify(header));
  const payloadPart = base64url(JSON.stringify(payload));
  const signature = sign(`${headerPart}.${payloadPart}`);
  return `${headerPart}.${payloadPart}.${signature}`;
}

export function verifyToken(token: string): TokenPayload | null {
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [headerPart, payloadPart, signature] = parts;
  const expected = sign(`${headerPart}.${payloadPart}`);
  const sigBuf = Buffer.from(signature);
  const expBuf = Buffer.from(expected);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }
  try {
    const payload = JSON.parse(base64urlDecode(payloadPart).toString('utf-8')) as TokenPayload;
    if (
      typeof payload.sub !== 'string' ||
      typeof payload.username !== 'string' ||
      typeof payload.exp !== 'number' ||
      Math.floor(Date.now() / 1000) > payload.exp
    ) {
      return null;
    }
    return payload;
  } catch {
    return null;
  }
}
