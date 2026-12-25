import type { Account } from '../../domain/account/account.js';
import type { LoginEmail } from '../../domain/account/value-objects.js';

export interface AccountRepository {
  /**
   * Stores a new account; false = its e-mail is already used, nothing written. Of two simultaneous calls with one e-mail, one
   * gets true. Rejects when the payer does not exist or has an account.
   */
  create(account: Account): Promise<boolean>;
  findByEmail(email: LoginEmail): Promise<Account | undefined>;
}
