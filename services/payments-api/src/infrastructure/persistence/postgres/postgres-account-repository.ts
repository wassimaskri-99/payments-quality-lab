import type { AccountRepository } from '../../../application/ports/account-repository.js';
import type { Account } from '../../../domain/account/account.js';
import type { LoginEmail } from '../../../domain/account/value-objects.js';
import { ACCOUNT_COLUMNS, type AccountRow, toAccount, toAccountValues } from './account.row.js';
import type { SqlSession } from './sql-session.js';

// A simultaneous account with the same e-mail waits here until the first transaction ends.
const CREATE = `
  INSERT INTO app.accounts (${ACCOUNT_COLUMNS}) VALUES ($1, $2, $3, $4, $5, $6)
  ON CONFLICT (email) DO NOTHING`;
const BY_EMAIL = `SELECT ${ACCOUNT_COLUMNS} FROM app.accounts WHERE email = $1`;

export class PostgresAccountRepository implements AccountRepository {
  constructor(private readonly db: SqlSession) {}

  async create(account: Account): Promise<boolean> {
    return (await this.db.execute(CREATE, toAccountValues(account))) === 1;
  }

  async findByEmail(email: LoginEmail): Promise<Account | undefined> {
    const [row] = await this.db.query<AccountRow>(BY_EMAIL, [email]);
    return row && toAccount(row);
  }
}
