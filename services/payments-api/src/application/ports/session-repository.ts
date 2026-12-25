import type { Account } from '../../domain/account/account.js';
import type { AccountId } from '../../domain/account/value-objects.js';

export interface NewSession {
  /** SHA-256 of the token: the token itself is only in the cookie. */
  readonly tokenHash: string;
  readonly account: Account;
  readonly createdAt: Date;
  readonly expiresAt: Date;
}

export interface SessionRepository {
  /** false = the account was disabled or got another password since it was read: nothing stored. */
  open(session: NewSession): Promise<boolean>;
  /** The session and its account as it is now; undefined when it is unknown, expired, or its account disabled. */
  find(tokenHash: string, now: Date): Promise<{ readonly account: Account; readonly expiresAt: Date } | undefined>;
  close(tokenHash: string): Promise<void>;
  /** `except`: the hash of the token of a session that stays open. */
  closeAllOf(accountId: AccountId, except?: string): Promise<void>;
  /** Deletes the expired sessions and returns how many. */
  purgeExpired(now: Date): Promise<number>;
}
