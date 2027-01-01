import type { AccountRepository } from '../../../application/ports/account-repository.js';
import type { NewSession, SessionRepository } from '../../../application/ports/session-repository.js';
import { isDisabled } from '../../../domain/account/account.js';
import type { AccountId } from '../../../domain/account/value-objects.js';
import type { Journal } from './journal.js';

/** Sessions of this process (PERSISTENCE=memory): a restart signs everybody out. Bounded by the purge. */
export class InMemorySessions implements SessionRepository {
  private readonly sessions = new Map<string, NewSession>();

  constructor(private readonly accounts: Pick<AccountRepository, 'findByEmail'>) {}

  async open(session: NewSession): Promise<boolean> {
    const account = await this.accounts.findByEmail(session.account.email);
    if (!account || isDisabled(account) || account.passwordHash !== session.account.passwordHash) return false;
    this.sessions.set(session.tokenHash, session);
    return true;
  }

  async find(tokenHash: string, now: Date) {
    const session = this.sessions.get(tokenHash);
    if (!session || session.expiresAt <= now) return undefined;
    const account = await this.accounts.findByEmail(session.account.email);
    return account && !isDisabled(account) ? { account, expiresAt: session.expiresAt } : undefined;
  }

  close(tokenHash: string): Promise<void> {
    this.sessions.delete(tokenHash);
    return Promise.resolve();
  }

  closeAllOf(accountId: AccountId): Promise<void> {
    this.remove(({ account }) => account.id === accountId);
    return Promise.resolve();
  }

  /** The same sessions, inside a unit of work: those it closes are open again when it fails. */
  in(journal: Journal): Pick<SessionRepository, 'closeAllOf'> {
    return {
      closeAllOf: accountId => {
        const closed = this.remove(({ account }) => account.id === accountId);
        journal.onRollback(() => closed.forEach(session => this.sessions.set(session.tokenHash, session)));
        return Promise.resolve();
      },
    };
  }

  purgeExpired(now: Date): Promise<number> {
    return Promise.resolve(this.remove(({ expiresAt }) => expiresAt <= now).length);
  }

  private remove(which: (session: NewSession) => boolean): readonly NewSession[] {
    const removed = [...this.sessions.values()].filter(which);
    for (const { tokenHash } of removed) this.sessions.delete(tokenHash);
    return removed;
  }
}
