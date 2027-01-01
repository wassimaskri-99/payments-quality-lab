import type { AdminCredentials } from '../application/use-cases/sync-admins.js';
import { LoginEmail } from '../domain/account/value-objects.js';
import { isPasswordHash } from '../infrastructure/security/scrypt-password-hasher.js';
import { type Env, int } from './env.js';

export interface AccountsConfig {
  /** The only admins there are; empty = none. */
  readonly admins: readonly AdminCredentials[];
  readonly sessionTtlMs: number;
  /** false = the cookie also goes over http: this machine only. */
  readonly secureCookie: boolean;
}

const MINUTE_MS = 60_000;
const MAX_TTL_MINUTES = 10_080; // a week

/** One wrong entry stops the start. It is told by its place: an address and a hash never go to a log. */
function adminAccounts(env: Env): readonly AdminCredentials[] {
  const list = env['ADMIN_ACCOUNTS'];
  if (!list) return [];
  const admins = list.split(',').map((entry, i) => parseAdmin(entry.trim(), i + 1));
  if (new Set(admins.map(({ email }) => email)).size < admins.length) {
    throw new Error('ADMIN_ACCOUNTS has the same e-mail twice');
  }
  return admins;
}

function parseAdmin(entry: string, place: number): AdminCredentials {
  const separator = entry.lastIndexOf('='); // an address can hold a "=", a hash cannot
  const passwordHash = entry.slice(separator + 1);
  try {
    if (!isPasswordHash(passwordHash)) throw new Error('not a hash');
    return { email: LoginEmail.parse(entry.slice(0, separator)), passwordHash };
  } catch {
    throw new Error(`ADMIN_ACCOUNTS: entry ${place} must be email=hash, the hash made by npm run password:hash`);
  }
}

function secureCookie(env: Env): boolean {
  const value = env['SESSION_COOKIE_SECURE'] || '1';
  if (value !== '0' && value !== '1') throw new Error(`SESSION_COOKIE_SECURE must be 0 or 1, got "${value}"`);
  return value === '1';
}

export const accountsConfig = (env: Env): AccountsConfig => ({
  admins: adminAccounts(env),
  sessionTtlMs: int(env, 'SESSION_TTL_MINUTES', 480, 1, MAX_TTL_MINUTES) * MINUTE_MS,
  secureCookie: secureCookie(env),
});
