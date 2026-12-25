import type { AccountRepository } from '../../../application/ports/account-repository.js';
import type { PayerRepository } from '../../../application/ports/payer-repository.js';
import type { Account } from '../../../domain/account/account.js';
import type { LoginEmail } from '../../../domain/account/value-objects.js';
import type { Journal } from './journal.js';

/** Accounts of this process (PERSISTENCE=memory): lost at each restart, like the payers. */
export class InMemoryAccounts {
  private readonly byEmail = new Map<LoginEmail, Account>();

  constructor(private readonly payers: Pick<PayerRepository, 'findById'>) {}

  findByEmail(email: LoginEmail): Promise<Account | undefined> {
    return Promise.resolve(this.byEmail.get(email));
  }

  in(journal: Journal): AccountRepository {
    return {
      findByEmail: email => this.findByEmail(email),
      create: async account => {
        // a simultaneous one waits for the outcome of the first one, like on a unique constraint of PostgreSQL
        await journal.lock(`account:${account.email}`);
        if (this.byEmail.has(account.email)) return false;
        await this.checkPayer(account);
        this.byEmail.set(account.email, account);
        journal.onRollback(() => this.byEmail.delete(account.email));
        return true;
      },
    };
  }

  private async checkPayer({ payerId }: Account): Promise<void> {
    if (!(await this.payers.findById(payerId))) throw new Error('Payer of the account not found');
    if ([...this.byEmail.values()].some(other => other.payerId === payerId)) {
      throw new Error('Payer already has an account');
    }
  }
}
