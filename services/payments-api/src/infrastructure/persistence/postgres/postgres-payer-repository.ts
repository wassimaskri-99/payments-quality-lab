import type { PageRequest } from '../../../application/ports/page-request.js';
import type { PayerRepository } from '../../../application/ports/payer-repository.js';
import type { Payer } from '../../../domain/payer/payer.js';
import type { PayerId } from '../../../domain/payer/value-objects.js';
import { sameRegistration } from '../payer-registration.js';
import { PAYER_COLUMNS, type PayerRow, toPayer, toPayerValues } from './payer.row.js';
import type { SqlSession } from './sql-session.js';

const INSERT = `
  INSERT INTO app.payers (${PAYER_COLUMNS}) VALUES ($1, $2, $3, $4, $5, $6)
  ON CONFLICT (provider_user_id) DO NOTHING
  RETURNING ${PAYER_COLUMNS}`;
const BY_PROVIDER_USER = `SELECT ${PAYER_COLUMNS} FROM app.payers WHERE provider_user_id = $1`;
const BY_ID = `SELECT ${PAYER_COLUMNS} FROM app.payers WHERE id = $1`;
const BY_IDS = `SELECT ${PAYER_COLUMNS} FROM app.payers WHERE id = ANY($1)`;
const PAGE = `
  SELECT ${PAYER_COLUMNS} FROM app.payers
  WHERE ($1::text IS NULL OR id = $1) AND ($2::timestamptz IS NULL OR (created_at, id) < ($2, $3))
  ORDER BY created_at DESC, id DESC
  LIMIT $4`;

export class PostgresPayerRepository implements PayerRepository {
  constructor(private readonly db: SqlSession) {}

  async save(payer: Payer): Promise<Payer> {
    const [inserted] = await this.db.query<PayerRow>(INSERT, toPayerValues(payer));
    if (inserted) return toPayer(inserted);
    const [stored] = await this.db.query<PayerRow>(BY_PROVIDER_USER, [payer.providerUserId]);
    if (!stored) throw new Error('Payer neither inserted nor found'); // payers are never deleted
    return sameRegistration(toPayer(stored), payer);
  }

  async findById(id: PayerId): Promise<Payer | undefined> {
    const [row] = await this.db.query<PayerRow>(BY_ID, [id]);
    return row && toPayer(row);
  }

  async findByIds(ids: readonly PayerId[]): Promise<readonly Payer[]> {
    return (await this.db.query<PayerRow>(BY_IDS, [ids])).map(toPayer);
  }

  async findPage(
    { id }: { readonly id?: string | undefined },
    { after, limit }: PageRequest,
  ): Promise<readonly Payer[]> {
    const values = [id ?? null, after?.createdAt ?? null, after?.id ?? null, limit];
    return (await this.db.query<PayerRow>(PAGE, values)).map(toPayer);
  }
}
