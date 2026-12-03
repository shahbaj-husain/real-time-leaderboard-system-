import crypto from 'crypto';

const KEY_LENGTH = 64;

/** Hashes a password with scrypt and a random per-password salt.
 *  Returns "salt:hash" (both hex). Node's built-in `crypto.scrypt` is a
 *  well-vetted KDF, so this needs no external library like bcrypt. */
export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, KEY_LENGTH).toString('hex');
  return `${salt}:${hash}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const [salt, hash] = stored.split(':');
  if (!salt || !hash) return false;
  const hashBuffer = Buffer.from(hash, 'hex');
  const candidateBuffer = crypto.scryptSync(password, salt, KEY_LENGTH);
  return hashBuffer.length === candidateBuffer.length && crypto.timingSafeEqual(hashBuffer, candidateBuffer);
}
