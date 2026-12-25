import type { Payin, PayinStatus } from '../../../domain/payin/payin.js';
import { Money, PayinId } from '../../../domain/payin/value-objects.js';
import { PayerId } from '../../../domain/payer/value-objects.js';
import { restoreStored } from '../restore-stored.js';

/** One row of app.payins, as `pg` returns it (bigint comes as a string). */
export interface PayinRow {
  readonly id: string;
  readonly payer_id: string;
  readonly provider_payin_id: string;
  readonly amount_cents: string;
  readonly currency: string;
  readonly status: PayinStatus; // guaranteed by chk_payins_status
  readonly failure_code: string | null;
  readonly return_url: string;
  readonly redirect_url: string;
  readonly created_at: Date;
  readonly updated_at: Date;
}

export const PAYIN_COLUMNS =
  'id, payer_id, provider_payin_id, amount_cents, currency, status, failure_code, return_url, redirect_url, created_at, updated_at';

/** Same order as PAYIN_COLUMNS. */
export const toPayinValues = (p: Payin): readonly unknown[] => [
  p.id,
  p.payerId,
  p.providerPayinId,
  p.amount.value,
  p.amount.currency,
  p.status,
  p.failureCode ?? null,
  p.returnUrl,
  p.redirectUrl,
  p.createdAt,
  p.updatedAt,
];

export const toPayin = (row: PayinRow): Payin =>
  restoreStored('pay-in', () => ({
    id: PayinId.parse(row.id),
    payerId: PayerId.parse(row.payer_id),
    providerPayinId: row.provider_payin_id,
    amount: Money.create(Number(row.amount_cents), row.currency), // at most 1 000 000: exact as a number
    status: row.status,
    ...(row.failure_code === null ? {} : { failureCode: row.failure_code }),
    returnUrl: row.return_url,
    redirectUrl: row.redirect_url,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }));
