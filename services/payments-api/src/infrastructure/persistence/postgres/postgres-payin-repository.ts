import type { RequestContext } from '../../../application/dto/request-context.js';
import type { PayinRepository, UnsettledWindow } from '../../../application/ports/payin-repository.js';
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
