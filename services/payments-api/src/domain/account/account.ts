import type { PayerId } from '../payer/value-objects.js';
import type { AccountId, LoginEmail } from './value-objects.js';

interface Credentials {
  readonly id: AccountId;
  readonly email: LoginEmail;
  /** Made by the port PasswordHasher, unreadable for the domain. */
  readonly passwordHash: string;
  readonly createdAt: Date;
}

/** A person who signs in to pay. Always one payer, and never the payer of another account. */
export interface UserAccount extends Credentials {
  readonly role: 'user';
  readonly payerId: PayerId;
}

/** Somebody of the platform: sees everything, never pays. */
export interface AdminAccount extends Credentials {
  readonly role: 'admin';
  /** Since when it cannot sign in any more; undefined = it can. */
  readonly disabledAt?: Date;
}

/** Entity: who can sign in (docs/adr/0014-accounts-sessions-authorisation.md). */
export type Account = UserAccount | AdminAccount;

export const openUserAccount = (account: Omit<UserAccount, 'role'>): UserAccount => ({ ...account, role: 'user' });

export const openAdminAccount = (credentials: Credentials): AdminAccount => ({ ...credentials, role: 'admin' });

export const isDisabled = (account: Account): boolean => account.role === 'admin' && account.disabledAt !== undefined;
