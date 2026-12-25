import { isDisabled, openAdminAccount } from '../../domain/account/account.js';
import type { AccountId, LoginEmail } from '../../domain/account/value-objects.js';
import type { Clock, IdGenerator } from '../ports/system.js';
import type { TransactionalStores, UnitOfWork } from '../ports/unit-of-work.js';

export interface SyncAdminsDeps {
  readonly unitOfWork: UnitOfWork;
  readonly clock: Clock;
  readonly ids: Pick<IdGenerator, 'newAccountId'>;
}

export interface AdminCredentials {
  readonly email: LoginEmail;
  readonly passwordHash: string;
}

export interface AdminsReport {
  readonly active: number;
  /** User accounts whose e-mail is listed: they stay users. */
  readonly refused: readonly AccountId[];
}

/**
 * Use case: the admins are those of the environment, no more and no less. All of it in one unit of work; several API
 * instances can do it at once. An admin that is removed or gets another password loses its sessions.
 */
export class SyncAdmins {
  constructor(private readonly deps: SyncAdminsDeps) {}

  execute(listed: readonly AdminCredentials[]): Promise<AdminsReport> {
    return this.deps.unitOfWork.run(async stores => {
      const refused: AccountId[] = [];
      for (const credentials of listed) {
        const userAccount = await this.store(credentials, stores);
        if (userAccount) refused.push(userAccount);
      }
      await this.disableOthers(new Set(listed.map(({ email }) => email)), stores);
      return { active: listed.length - refused.length, refused };
    });
  }

  /** The id of the user account that has this e-mail, if there is one. */
  private async store(credentials: AdminCredentials, { accounts, sessions }: TransactionalStores) {
    const { ids, clock } = this.deps;
    const { email, passwordHash } = credentials;
    const admin = openAdminAccount({ id: ids.newAccountId(), email, passwordHash, createdAt: clock.now() });
    if (await accounts.create(admin)) return undefined;
    const stored = await accounts.findByEmail(email);
    if (stored?.role !== 'admin') return stored?.id;
    if (stored.passwordHash === passwordHash && !isDisabled(stored)) return undefined;
    const { id, createdAt } = stored;
    await accounts.updateAdmin(openAdminAccount({ id, email, passwordHash, createdAt }));
    await sessions.closeAllOf(id);
    return undefined;
  }

  private async disableOthers(listed: ReadonlySet<LoginEmail>, { accounts, sessions }: TransactionalStores) {
    for (const admin of await accounts.findAdmins()) {
      if (listed.has(admin.email) || isDisabled(admin)) continue;
      await accounts.updateAdmin({ ...admin, disabledAt: this.deps.clock.now() });
      await sessions.closeAllOf(admin.id);
    }
  }
}
