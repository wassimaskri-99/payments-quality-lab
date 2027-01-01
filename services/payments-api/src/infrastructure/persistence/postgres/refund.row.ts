import { AccountId, LoginEmail } from '../../../domain/account/value-objects.js';
import { Money, PayinId } from '../../../domain/payin/value-objects.js';
import { type Refund, RefundId, type RefundStatus } from '../../../domain/refund/refund.js';
import { restoreStored } from '../restore-stored.js';

/** One row of app.refunds with the e-mail of its admin, as `pg` returns it. */
export interface RefundRow {
  readonly id: string;
  readonly payin_id: string;
  readonly amount_cents: string; // bigint
  readonly currency: string;
  readonly status: RefundStatus; // guaranteed by chk_refunds_status
  readonly failure_code: string | null;
  readonly provider_refund_id: string | null;
  readonly request_key: string;
  readonly requested_by: string;
  readonly requested_by_email: string;
  readonly request_id: string;
  readonly created_at: Date;
  readonly updated_at: Date;
}

export const REFUND_COLUMNS =
  'id, payin_id, amount_cents, currency, status, failure_code, provider_refund_id, request_key, requested_by, request_id, created_at, updated_at';

/** Same order as REFUND_COLUMNS. */
export const toRefundValues = (r: Refund): readonly unknown[] => [
  ...[r.id, r.payinId, r.amount.value, r.amount.currency, r.status, r.failureCode ?? null, r.providerRefundId ?? null],
  ...[r.requestKey, r.requestedBy.accountId, r.requestId, r.createdAt, r.updatedAt],
];

export const toRefund = (row: RefundRow): Refund =>
  restoreStored('refund', () => ({
    id: RefundId.parse(row.id),
    payinId: PayinId.parse(row.payin_id),
    amount: Money.create(Number(row.amount_cents), row.currency), // at most 1 000 000: exact as a number
    status: row.status,
    ...(row.failure_code === null ? {} : { failureCode: row.failure_code }),
    ...(row.provider_refund_id === null ? {} : { providerRefundId: row.provider_refund_id }),
    requestKey: row.request_key,
    requestedBy: { accountId: AccountId.parse(row.requested_by), email: LoginEmail.parse(row.requested_by_email) },
    requestId: row.request_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }));
