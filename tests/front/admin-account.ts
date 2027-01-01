// The admin of a local stack (tests/front, scripts/front.sh). The API gets its password as a hash (docs/adr/0014).
import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';

export const ADMIN_EMAIL = 'admin@example.com';
const COST = { N: 16_384, r: 8, p: 5 };
const LENGTH = 32;

/** `scrypt:N:r:p:salt:hash`, base64url, of the password after NFKC. */
export function hashOf(password: string, salt = randomBytes(16)): string {
  const hash = scryptSync(password.normalize('NFKC'), salt, LENGTH, COST);
  return ['scrypt', COST.N, COST.r, COST.p, salt.toString('base64url'), hash.toString('base64url')].join(':');
}

export function isPasswordOf(stored: string, password: string): boolean {
  const salt = Buffer.from(stored.split(':')[4] ?? '', 'base64url');
  return timingSafeEqual(Buffer.from(hashOf(password, salt)), Buffer.from(stored));
}

export const adminAccounts = (password: string): string => `${ADMIN_EMAIL}=${hashOf(password)}`;
