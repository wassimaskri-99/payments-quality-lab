import type { Account } from '../../domain/account/account.js';
import type { OpenedSession } from '../dto/session.dto.js';
import { toSessionView } from '../dto/session.mapper.js';
import type { SessionRepository } from '../ports/session-repository.js';
import type { Clock } from '../ports/system.js';
import { sha256 } from './sha256.js';

export interface OpenSessionDeps {
  readonly sessions: Pick<SessionRepository, 'open'>;
  readonly clock: Clock;
  /** Impossible to guess: 32 random bytes. */
  readonly newToken: () => string;
  readonly ttlMs: number;
}

/** Opens a new session for an account whose owner has just been recognised. Fixed life, never prolonged. */
export class OpenSession {
  constructor(private readonly deps: OpenSessionDeps) {}

  /** undefined = the account was disabled or got another password meanwhile. */
  async execute(account: Account): Promise<OpenedSession | undefined> {
    const { sessions, clock, newToken, ttlMs } = this.deps;
    const token = newToken();
    const createdAt = clock.now();
    const expiresAt = new Date(createdAt.getTime() + ttlMs);
    const opened = await sessions.open({ tokenHash: sha256(token), account, createdAt, expiresAt });
    return opened ? { token, session: toSessionView(account, expiresAt) } : undefined;
  }
}
