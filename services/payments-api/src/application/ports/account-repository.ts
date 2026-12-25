import type { Account, AdminAccount, UserAccount } from '../../domain/account/account.js';
import type { LoginEmail } from '../../domain/account/value-objects.js';

export interface AccountRepository {
  /**
   * Stores a new account; false = its e-mail is already used, nothing written. Of two simultaneous calls with one e-mail, one
   * gets true. Rejects when the payer does not exist or has an account.
   */
  create(account: Account): Promise<boolean>;
  /** Disabled admins too. */
  findByEmail(email: LoginEmail): Promise<Account | undefined>;
  /**
   * Gives another password hash to a stored user. false = its hash is no longer the one of `user`: changed since it was read,
   * nothing written.
   */
  changePassword(user: UserAccount, passwordHash: string): Promise<boolean>;
  findAdmins(): Promise<readonly AdminAccount[]>;
  /** Replaces the password hash and `disabledAt` of a stored admin; nothing else of it can change. */
  updateAdmin(admin: AdminAccount): Promise<void>;
}
