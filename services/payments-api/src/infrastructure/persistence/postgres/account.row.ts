import type { Account } from '../../../domain/account/account.js';
import { AccountId, LoginEmail } from '../../../domain/account/value-objects.js';
import { PayerId } from '../../../domain/payer/value-objects.js';
import { restoreStored } from '../restore-stored.js';

interface CommonFields {
  readonly id: string;
  readonly email: string;
  readonly password_hash: string;
  readonly created_at: Date;
}

/** One row of app.accounts, as `pg` returns it (chk_accounts_role_payer_id ties the fields together). */
export type AccountRow =
  | (CommonFields & { readonly role: 'user'; readonly payer_id: string; readonly disabled_at: null })
  | (CommonFields & { readonly role: 'admin'; readonly payer_id: null; readonly disabled_at: Date | null });

export const ACCOUNT_COLUMNS = 'id, email, password_hash, role, payer_id, disabled_at, created_at';

/** Same order as ACCOUNT_COLUMNS. */
export const toAccountValues = (a: Account): readonly unknown[] => [
  a.id,
  a.email,
  a.passwordHash,
  a.role,
  a.role === 'user' ? a.payerId : null,
  a.role === 'admin' ? (a.disabledAt ?? null) : null,
  a.createdAt,
];

export const toAccount = (row: AccountRow): Account =>
  restoreStored('account', () => {
    const credentials = {
      id: AccountId.parse(row.id),
      email: LoginEmail.parse(row.email),
      passwordHash: row.password_hash,
      createdAt: row.created_at,
    };
    if (row.role === 'user') return { ...credentials, role: 'user', payerId: PayerId.parse(row.payer_id) };
    return { ...credentials, role: 'admin', ...(row.disabled_at === null ? {} : { disabledAt: row.disabled_at }) };
  });
