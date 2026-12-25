import type { Account } from '../../../domain/account/account.js';
import { AccountId, LoginEmail } from '../../../domain/account/value-objects.js';
import { PayerId } from '../../../domain/payer/value-objects.js';
import { restoreStored } from '../restore-stored.js';

/** One row of app.accounts, as `pg` returns it. */
export interface AccountRow {
  readonly id: string;
  readonly email: string;
  readonly password_hash: string;
  readonly role: 'user'; // guaranteed by chk_accounts_role
  readonly payer_id: string;
  readonly created_at: Date;
}

export const ACCOUNT_COLUMNS = 'id, email, password_hash, role, payer_id, created_at';

/** Same order as ACCOUNT_COLUMNS. */
export const toAccountValues = (a: Account): readonly unknown[] => [
  a.id,
  a.email,
  a.passwordHash,
  a.role,
  a.payerId,
  a.createdAt,
];

export const toAccount = (row: AccountRow): Account =>
  restoreStored('account', () => ({
    id: AccountId.parse(row.id),
    email: LoginEmail.parse(row.email),
    passwordHash: row.password_hash,
    role: row.role,
    payerId: PayerId.parse(row.payer_id),
    createdAt: row.created_at,
  }));
