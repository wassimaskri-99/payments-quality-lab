import type { NewSession, SessionRepository } from '../../../application/ports/session-repository.js';
import type { AccountId } from '../../../domain/account/value-objects.js';
import { ACCOUNT_COLUMNS, type AccountRow, toAccount } from './account.row.js';
import { purgeByBatches } from './purge.js';
import type { SqlSession } from './sql-session.js';

// FOR SHARE: waits for an admin being removed or changed at this moment, then looks at the account again
const OPEN = `
  INSERT INTO app.sessions (token_hash, account_id, created_at, expires_at)
  SELECT $1, id, $4::timestamptz, $5::timestamptz FROM app.accounts
  WHERE id = $2 AND password_hash = $3 AND disabled_at IS NULL
  FOR SHARE`;
const FIND = `
  SELECT session.expires_at, account.* FROM app.sessions AS session
  JOIN LATERAL (SELECT ${ACCOUNT_COLUMNS} FROM app.accounts WHERE id = session.account_id) AS account ON true
  WHERE session.token_hash = $1 AND session.expires_at > $2 AND account.disabled_at IS NULL`;
const CLOSE = 'DELETE FROM app.sessions WHERE token_hash = $1';
const CLOSE_ALL = 'DELETE FROM app.sessions WHERE account_id = $1 AND token_hash IS DISTINCT FROM $2';
const PURGE = `
  DELETE FROM app.sessions
  WHERE token_hash IN (SELECT token_hash FROM app.sessions WHERE expires_at <= $1 LIMIT $2)`;

export class PostgresSessionRepository implements SessionRepository {
  constructor(private readonly db: SqlSession) {}

  async open({ tokenHash, account, createdAt, expiresAt }: NewSession): Promise<boolean> {
    return (await this.db.execute(OPEN, [tokenHash, account.id, account.passwordHash, createdAt, expiresAt])) === 1;
  }

  async find(tokenHash: string, now: Date) {
    const [row] = await this.db.query<AccountRow & { expires_at: Date }>(FIND, [tokenHash, now]);
    return row && { account: toAccount(row), expiresAt: row.expires_at };
  }

  async close(tokenHash: string): Promise<void> {
    await this.db.execute(CLOSE, [tokenHash]);
  }

  async closeAllOf(accountId: AccountId, except?: string): Promise<void> {
    await this.db.execute(CLOSE_ALL, [accountId, except ?? null]);
  }

  purgeExpired(now: Date): Promise<number> {
    return purgeByBatches(this.db, PURGE, now);
  }
}
