import { ApplicationError } from '../application-error.js';
import type { Actor } from '../dto/actor.js';
import type { SessionView } from '../dto/session.dto.js';
import { toActor, toSessionView } from '../dto/session.mapper.js';
import type { SessionRepository } from '../ports/session-repository.js';
import type { Clock } from '../ports/system.js';
import { sha256 } from './sha256.js';

export interface ReadSessionDeps {
  readonly sessions: Pick<SessionRepository, 'find'>;
  readonly clock: Clock;
  /** Resolves once the admins of the environment are stored: before, a removed one still has its sessions. */
  readonly adminsUpToDate: () => Promise<void>;
}

export interface ActiveSession {
  readonly actor: Actor;
  readonly session: SessionView;
}

/** Use case: who sends this token. Asked for every request that needs a session. */
export class ReadSession {
  constructor(private readonly deps: ReadSessionDeps) {}

  async execute(token: string | undefined): Promise<ActiveSession> {
    const found = token && (await this.find(token));
    if (!found) throw new ApplicationError('UNAUTHENTICATED', 'Sign in first');
    return { actor: toActor(found.account), session: toSessionView(found.account, found.expiresAt) };
  }

  private async find(token: string) {
    await this.deps.adminsUpToDate();
    return this.deps.sessions.find(sha256(token), this.deps.clock.now());
  }
}
