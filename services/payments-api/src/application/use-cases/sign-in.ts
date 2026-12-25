import { type Account, isDisabled } from '../../domain/account/account.js';
import { LoginEmail, Password } from '../../domain/account/value-objects.js';
import { DomainError } from '../../domain/shared/domain-error.js';
import { ApplicationError } from '../application-error.js';
import type { OpenedSession, SignInCommand } from '../dto/session.dto.js';
import type { AccountRepository } from '../ports/account-repository.js';
import type { ComparePassword } from './compare-password.js';
import type { OpenSession } from './open-session.js';

export interface SignInDeps {
  readonly accounts: Pick<AccountRepository, 'findByEmail'>;
  readonly comparePassword: Pick<ComparePassword, 'execute' | 'forgetAttempts'>;
  readonly openSession: Pick<OpenSession, 'execute'>;
  /** Resolves once the admins of the environment are stored: before, a removed one could still sign in. */
  readonly adminsUpToDate: () => Promise<void>;
}

/** Use case: sign in. The answer never says whether the e-mail or the password is wrong, nor takes another time. */
export class SignIn {
  constructor(private readonly deps: SignInDeps) {}

  async execute(cmd: SignInCommand): Promise<OpenedSession> {
    await this.deps.adminsUpToDate();
    const { comparePassword } = this.deps;
    const account = await this.findAccount(cmd.email);
    const password = Password.typed(cmd.password);
    const recognised = await comparePassword.execute(cmd.email, password, account?.passwordHash);
    const opened = account && recognised && !isDisabled(account) && (await this.deps.openSession.execute(account));
    if (!opened) throw new ApplicationError('INVALID_CREDENTIALS', 'Wrong e-mail or password');
    await comparePassword.forgetAttempts(cmd.email);
    return opened;
  }

  /** What is not an e-mail is the e-mail of nobody. */
  private async findAccount(email: string): Promise<Account | undefined> {
    try {
      return await this.deps.accounts.findByEmail(LoginEmail.parse(email));
    } catch (error) {
      if (error instanceof DomainError) return undefined;
      throw error;
    }
  }
}
