import type { Payer } from '../../../domain/payer/payer.js';
import { Email, PayerId, PersonName } from '../../../domain/payer/value-objects.js';
import { restoreStored } from '../restore-stored.js';

/** One row of app.payers, as `pg` returns it. */
export interface PayerRow {
  readonly id: string;
  readonly provider_user_id: string;
  readonly first_name: string;
  readonly last_name: string;
  readonly email: string;
  readonly created_at: Date;
}

/** Same order as PAYER_COLUMNS. */
export const toPayerValues = (payer: Payer): readonly unknown[] => [
  payer.id,
  payer.providerUserId,
  payer.firstName,
  payer.lastName,
  payer.email,
  payer.createdAt,
];

export const PAYER_COLUMNS = 'id, provider_user_id, first_name, last_name, email, created_at';

export const toPayer = (row: PayerRow): Payer =>
  restoreStored('payer', () => ({
    id: PayerId.parse(row.id),
    firstName: PersonName.parse(row.first_name, 'firstName'),
    lastName: PersonName.parse(row.last_name, 'lastName'),
    email: Email.parse(row.email),
    providerUserId: row.provider_user_id,
    createdAt: row.created_at,
  }));
