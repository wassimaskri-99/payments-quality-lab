import type { RequestContext } from '../../../application/dto/request-context.js';
import type { PageRequest } from '../../../application/ports/page-request.js';
import type { PayinFilter, PayinRepository, UnsettledWindow } from '../../../application/ports/payin-repository.js';
import type { Payin, PayinStatus } from '../../../domain/payin/payin.js';
import type { PayinId } from '../../../domain/payin/value-objects.js';
import { samePayin } from '../payin-registration.js';
import { PAYIN_COLUMNS, type PayinRow, toPayin, toPayinValues } from './payin.row.js';
import type { SqlSession } from './sql-session.js';

// Pay-in and history line in one statement: both are written or none, also outside a unit of work.
const CREATE = `
  WITH created AS (
    INSERT INTO app.payins (${PAYIN_COLUMNS}) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
    ON CONFLICT (provider_payin_id) DO NOTHING
    RETURNING id, status, created_at
  )
  INSERT INTO app.payin_status_history (payin_id, from_status, to_status, request_id, occurred_at)
  SELECT id, NULL, status, $12, created_at FROM created`;
const CHANGE_STATUS = `
  WITH changed AS (
    UPDATE app.payins SET status = $3, failure_code = $4, updated_at = $5 WHERE id = $1 AND status = $2
    RETURNING id
  )
  INSERT INTO app.payin_status_history (payin_id, from_status, to_status, request_id, occurred_at)
  SELECT id, $2, $3, $6, $5 FROM changed`;
const BY_ID = `SELECT ${PAYIN_COLUMNS} FROM app.payins WHERE id = $1`;
const LOCK = `${BY_ID} FOR UPDATE`;
const CREATED_BY = 'SELECT request_id FROM app.payin_status_history WHERE payin_id = $1 AND from_status IS NULL';
const BY_PROVIDER_PAYIN = `SELECT ${PAYIN_COLUMNS} FROM app.payins WHERE provider_payin_id = $1`;
// both served by ix_payins_unsettled: the literal 'CREATED' is what lets PostgreSQL use this partial index
const UNSETTLED = `
  SELECT ${PAYIN_COLUMNS} FROM app.payins
  WHERE status = 'CREATED' AND created_at BETWEEN $1 AND $2
    AND ($3::timestamptz IS NULL OR (created_at, id) > ($3, $4))
  ORDER BY created_at, id
  LIMIT $5`;
const COUNT_UNSETTLED = `SELECT count(*)::int AS n FROM app.payins WHERE status = 'CREATED' AND created_at < $1`;

// PostgreSQL plans it with the values of each call: a filter that is NULL disappears, the others can use their index
const PAGE = `
  SELECT ${PAYIN_COLUMNS} FROM app.payins
  WHERE ($1::text IS NULL OR id = $1 OR provider_payin_id = $1)
    AND ($2::text IS NULL OR payer_id = $2)
    AND ($3::text IS NULL OR status = $3)
    AND ($4::text IS NULL OR currency = $4)
    AND ($5::bigint IS NULL OR amount_cents >= $5)
    AND ($6::bigint IS NULL OR amount_cents <= $6)
    AND ($7::timestamptz IS NULL OR created_at >= $7)
    AND ($8::timestamptz IS NULL OR created_at < $8)
    AND ($9::timestamptz IS NULL OR (created_at, id) < ($9, $10))
    AND ($11::text IS NULL OR EXISTS (SELECT 1 FROM app.refunds AS r WHERE r.payin_id = payins.id AND r.status = $11))
  ORDER BY created_at DESC, id DESC
  LIMIT $12`;

export class PostgresPayinRepository implements PayinRepository {
  constructor(private readonly db: SqlSession) {}

  async create(payin: Payin, ctx: RequestContext): Promise<Payin> {
    const created = await this.db.execute(CREATE, [...toPayinValues(payin), ctx.requestId]);
    if (created === 1) return payin;
    const stored = await this.findByProviderPayinId(payin.providerPayinId);
    if (!stored) throw new Error('Pay-in neither inserted nor found'); // pay-ins are never deleted
    return samePayin(stored, payin);
  }

  findById(id: PayinId): Promise<Payin | undefined> {
    return this.findOne(BY_ID, id);
  }

  lock(id: PayinId): Promise<Payin | undefined> {
    return this.findOne(LOCK, id);
  }

  async creationRequestId(id: PayinId): Promise<string | undefined> {
    const [row] = await this.db.query<{ request_id: string }>(CREATED_BY, [id]);
    return row?.request_id;
  }

  findByProviderPayinId(providerPayinId: string): Promise<Payin | undefined> {
    return this.findOne(BY_PROVIDER_PAYIN, providerPayinId);
  }

  async changeStatus(payin: Payin, from: PayinStatus, ctx: RequestContext): Promise<boolean> {
    const values = [payin.id, from, payin.status, payin.failureCode ?? null, payin.updatedAt, ctx.requestId];
    return (await this.db.execute(CHANGE_STATUS, values)) === 1;
  }

  async findPage(filter: PayinFilter, { after, limit }: PageRequest): Promise<readonly Payin[]> {
    const { id, payerId, status, currency, minAmount, maxAmount, createdFrom, createdTo, refundStatus } = filter;
    const filters = [id, payerId, status, currency, minAmount, maxAmount, createdFrom, createdTo];
    const values = [...filters, after?.createdAt, after?.id, refundStatus].map(value => value ?? null);
    return (await this.db.query<PayinRow>(PAGE, [...values, limit])).map(toPayin);
  }

  async findUnsettled({ from, to, after, limit }: UnsettledWindow): Promise<readonly Payin[]> {
    const values = [from, to, after?.createdAt ?? null, after?.id ?? null, limit];
    return (await this.db.query<PayinRow>(UNSETTLED, values)).map(toPayin);
  }

  async countUnsettledBefore(date: Date): Promise<number> {
    const [row] = await this.db.query<{ n: number }>(COUNT_UNSETTLED, [date]);
    return row?.n ?? 0;
  }

  private async findOne(sql: string, value: string): Promise<Payin | undefined> {
    const [row] = await this.db.query<PayinRow>(sql, [value]);
    return row && toPayin(row);
  }
}
