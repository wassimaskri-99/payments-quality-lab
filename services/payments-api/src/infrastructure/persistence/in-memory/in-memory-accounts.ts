import type { AccountRepository } from '../../../application/ports/account-repository.js';
import type { PayerRepository } from '../../../application/ports/payer-repository.js';
import type { Account, AdminAccount, UserAccount } from '../../../domain/account/account.js';
import type { LoginEmail } from '../../../domain/account/value-objects.js';
import type { PayerId } from '../../../domain/payer/value-objects.js';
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
      findAdmins: () => Promise.resolve([...this.byEmail.values()].filter(a => a.role === 'admin')),
      updateAdmin: admin => this.updateAdmin(admin, journal),
      changePassword: (user, passwordHash) => this.changePassword(user, passwordHash, journal),
      create: async account => {
        // a simultaneous one waits for the outcome of the first one, like on a unique constraint of PostgreSQL
        await journal.lock(`account:${account.email}`);
        if (this.byEmail.has(account.email)) return false;
        if (account.role === 'user') await this.checkPayer(account.payerId);
        this.byEmail.set(account.email, account);
        journal.onRollback(() => this.byEmail.delete(account.email));
        return true;
      },
    };
  }

  private async updateAdmin(admin: AdminAccount, journal: Journal): Promise<void> {
    await journal.lock(`account:${admin.email}`);
    const stored = this.byEmail.get(admin.email);
    if (stored?.role !== 'admin') throw new Error('Admin to update not found');
    this.byEmail.set(admin.email, admin);
    journal.onRollback(() => this.byEmail.set(admin.email, stored));
  }

  private async changePassword(user: UserAccount, passwordHash: string, journal: Journal): Promise<boolean> {
    await journal.lock(`account:${user.email}`);
    const stored = this.byEmail.get(user.email);
    if (stored?.role !== 'user' || stored.passwordHash !== user.passwordHash) return false;
    this.byEmail.set(user.email, { ...stored, passwordHash });
    journal.onRollback(() => this.byEmail.set(user.email, stored));
    return true;
  }

  private async checkPayer(payerId: PayerId): Promise<void> {
    if (!(await this.payers.findById(payerId))) throw new Error('Payer of the account not found');
    const hasAccount = [...this.byEmail.values()].some(other => other.role === 'user' && other.payerId === payerId);
    if (hasAccount) throw new Error('Payer already has an account');
  }
}
