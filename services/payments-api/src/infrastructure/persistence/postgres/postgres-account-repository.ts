import type { AccountRepository } from '../../../application/ports/account-repository.js';
import type { Account, AdminAccount, UserAccount } from '../../../domain/account/account.js';
import type { LoginEmail } from '../../../domain/account/value-objects.js';
import { ACCOUNT_COLUMNS, type AccountRow, toAccount, toAccountValues } from './account.row.js';
import type { SqlSession } from './sql-session.js';

// A simultaneous account with the same e-mail waits here until the first transaction ends.
const CREATE = `
  INSERT INTO app.accounts (${ACCOUNT_COLUMNS}) VALUES ($1, $2, $3, $4, $5, $6, $7)
  ON CONFLICT (email) DO NOTHING`;
const BY_EMAIL = `SELECT ${ACCOUNT_COLUMNS} FROM app.accounts WHERE email = $1`;
// always in the same order: two API instances that start together never wait for each other
const ADMINS = `SELECT ${ACCOUNT_COLUMNS} FROM app.accounts WHERE role = 'admin' ORDER BY id`;
const UPDATE_ADMIN = `UPDATE app.accounts SET password_hash = $2, disabled_at = $3 WHERE id = $1 AND role = 'admin'`;
const CHANGE_PASSWORD = `
  UPDATE app.accounts SET password_hash = $3 WHERE id = $1 AND password_hash = $2 AND role = 'user'`;

export class PostgresAccountRepository implements AccountRepository {
  constructor(private readonly db: SqlSession) {}

  async create(account: Account): Promise<boolean> {
    return (await this.db.execute(CREATE, toAccountValues(account))) === 1;
  }

  async findByEmail(email: LoginEmail): Promise<Account | undefined> {
    const [row] = await this.db.query<AccountRow>(BY_EMAIL, [email]);
    return row && toAccount(row);
  }

  async changePassword(user: UserAccount, passwordHash: string): Promise<boolean> {
    return (await this.db.execute(CHANGE_PASSWORD, [user.id, user.passwordHash, passwordHash])) === 1;
  }

  async findAdmins(): Promise<readonly AdminAccount[]> {
    const accounts = (await this.db.query<AccountRow>(ADMINS)).map(toAccount);
    return accounts.filter(account => account.role === 'admin');
  }

  async updateAdmin({ id, passwordHash, disabledAt }: AdminAccount): Promise<void> {
    const updated = await this.db.execute(UPDATE_ADMIN, [id, passwordHash, disabledAt ?? null]);
    if (updated !== 1) throw new Error('Admin to update not found');
  }
}
