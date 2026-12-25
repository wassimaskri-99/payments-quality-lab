import type { PayerId } from '../payer/value-objects.js';
import type { AccountId, LoginEmail } from './value-objects.js';

interface Credentials {
  readonly id: AccountId;
  readonly email: LoginEmail;
  /** Made by the port PasswordHasher, unreadable for the domain. */
  readonly passwordHash: string;
  readonly createdAt: Date;
}

/** Entity: a person who signs in to pay. Always one payer, and never the payer of another account. */
export interface UserAccount extends Credentials {
  readonly role: 'user';
  readonly payerId: PayerId;
}

/** Who can sign in (docs/adr/0014-accounts-sessions-authorisation.md). */
export type Account = UserAccount;

export const openUserAccount = (account: Omit<UserAccount, 'role'>): UserAccount => ({ ...account, role: 'user' });
