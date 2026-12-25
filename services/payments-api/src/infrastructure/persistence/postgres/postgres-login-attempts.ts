import type { CountedAttempts, LoginAttempts } from '../../../application/ports/login-attempts.js';
import { purgeByBatches } from './purge.js';
import type { SqlSession } from './sql-session.js';

// One statement: PostgreSQL locks the row, so that two simultaneous attempts never get the same number.
const COUNT = `
  INSERT INTO app.login_attempts AS counted (email_hash, attempts, expires_at) VALUES ($1, 1, $3)
  ON CONFLICT (email_hash) DO UPDATE SET
    attempts = CASE WHEN counted.expires_at > $2 THEN counted.attempts + 1 ELSE 1 END,
    expires_at = CASE WHEN counted.expires_at > $2 THEN counted.expires_at ELSE EXCLUDED.expires_at END
  RETURNING attempts, expires_at`;
const FORGET = 'DELETE FROM app.login_attempts WHERE email_hash = $1';
const PURGE = `
  DELETE FROM app.login_attempts
  WHERE email_hash IN (SELECT email_hash FROM app.login_attempts WHERE expires_at <= $1 LIMIT $2) AND expires_at <= $1`;

export class PostgresLoginAttempts implements LoginAttempts {
  constructor(private readonly db: SqlSession) {}

  async count(emailHash: string, now: Date, windowMs: number): Promise<CountedAttempts> {
    const values = [emailHash, now, new Date(now.getTime() + windowMs)];
    const [row] = await this.db.query<{ attempts: number; expires_at: Date }>(COUNT, values);
    if (!row) throw new Error('Attempt not counted');
    return { attempts: row.attempts, until: row.expires_at };
  }

  async forget(emailHash: string): Promise<void> {
    await this.db.execute(FORGET, [emailHash]);
  }

  purgeExpired(now: Date): Promise<number> {
    return purgeByBatches(this.db, PURGE, now);
  }
}
