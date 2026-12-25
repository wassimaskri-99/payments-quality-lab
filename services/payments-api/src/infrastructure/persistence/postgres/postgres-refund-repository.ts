import type { RefundRepository, UnsettledRefunds } from '../../../application/ports/refund-repository.js';
import type { PayinId } from '../../../domain/payin/value-objects.js';
import type { Refund, RefundId } from '../../../domain/refund/refund.js';
import { REFUND_COLUMNS, type RefundRow, toRefund, toRefundValues } from './refund.row.js';
import type { SqlSession } from './sql-session.js';

const CREATE = `
  INSERT INTO app.refunds (${REFUND_COLUMNS}) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
  ON CONFLICT (request_key) DO NOTHING`;
const SELECT = `
  SELECT refund.*, admin.email AS requested_by_email
  FROM app.refunds AS refund JOIN app.accounts AS admin ON admin.id = refund.requested_by`;
const BY_ID = `${SELECT} WHERE refund.id = $1`;
const BY_REQUEST_KEY = `${SELECT} WHERE refund.request_key = $1`;
const BY_PAYIN = `${SELECT} WHERE refund.payin_id = $1 ORDER BY refund.created_at, refund.id`;
const BY_PROVIDER_REFUND = `${SELECT} WHERE refund.provider_refund_id = $1`;
const UPDATE = `
  UPDATE app.refunds SET status = $2, failure_code = $3, provider_refund_id = $4, updated_at = $5
  WHERE id = $1 AND status = 'CREATED' AND (provider_refund_id IS NULL OR provider_refund_id = $4)`;
const REFUNDED = `
  SELECT payin_id, sum(amount_cents)::int AS cents FROM app.refunds
  WHERE payin_id = ANY($1) AND status = 'SUCCEEDED' GROUP BY payin_id`;

// both served by ix_refunds_unsettled: the literal 'CREATED' is what lets PostgreSQL use this partial index
export const OLDEST_REFUND =
  'CASE WHEN refund.provider_refund_id IS NULL THEN $1::timestamptz ELSE $2::timestamptz END';
const UNSETTLED = `
  ${SELECT}
  WHERE refund.status = 'CREATED' AND refund.created_at >= ${OLDEST_REFUND} AND refund.created_at <= $3
    AND ($4::timestamptz IS NULL OR (refund.created_at, refund.id) > ($4, $5))
  ORDER BY refund.created_at, refund.id
  LIMIT $6`;
const COUNT_ABANDONED = `
  SELECT count(*)::int AS n FROM app.refunds AS refund
  WHERE refund.status = 'CREATED' AND refund.created_at < ${OLDEST_REFUND}`;

export class PostgresRefundRepository implements RefundRepository {
  constructor(private readonly db: SqlSession) {}

  async create(refund: Refund): Promise<boolean> {
    return (await this.db.execute(CREATE, toRefundValues(refund))) === 1;
  }

  findById(id: RefundId): Promise<Refund | undefined> {
    return this.findOne(BY_ID, id);
  }

  findByRequestKey(requestKey: string): Promise<Refund | undefined> {
    return this.findOne(BY_REQUEST_KEY, requestKey);
  }

  findByProviderRefundId(providerRefundId: string): Promise<Refund | undefined> {
    return this.findOne(BY_PROVIDER_REFUND, providerRefundId);
  }

  async findByPayin(payinId: PayinId): Promise<readonly Refund[]> {
    return (await this.db.query<RefundRow>(BY_PAYIN, [payinId])).map(toRefund);
  }

  async update({ id, status, failureCode, providerRefundId, updatedAt }: Refund): Promise<boolean> {
    const values = [id, status, failureCode ?? null, providerRefundId ?? null, updatedAt];
    return (await this.db.execute(UPDATE, values)) === 1;
  }

  async refundedCents(payinIds: readonly PayinId[]): Promise<ReadonlyMap<PayinId, number>> {
    const rows = await this.db.query<{ payin_id: PayinId; cents: number }>(REFUNDED, [payinIds]);
    return new Map(rows.map(({ payin_id, cents }) => [payin_id, cents]));
  }

  async findUnsettled({ askedFrom, readFrom, to, after, limit }: UnsettledRefunds): Promise<readonly Refund[]> {
    const values = [askedFrom, readFrom, to, after?.createdAt ?? null, after?.id ?? null, limit];
    return (await this.db.query<RefundRow>(UNSETTLED, values)).map(toRefund);
  }

  async countAbandoned({ askedFrom, readFrom }: Pick<UnsettledRefunds, 'readFrom' | 'askedFrom'>): Promise<number> {
    const [row] = await this.db.query<{ n: number }>(COUNT_ABANDONED, [askedFrom, readFrom]);
    return row?.n ?? 0;
  }

  private async findOne(sql: string, value: string): Promise<Refund | undefined> {
    const [row] = await this.db.query<RefundRow>(sql, [value]);
    return row && toRefund(row);
  }
}
