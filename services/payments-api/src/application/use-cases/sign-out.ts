import type { SessionRepository } from '../ports/session-repository.js';
import { sha256 } from './sha256.js';

/** Use case: this session no longer exists, also when it never did. */
export class SignOut {
  constructor(private readonly sessions: Pick<SessionRepository, 'close'>) {}

  async execute(token: string | undefined): Promise<void> {
    if (token) await this.sessions.close(sha256(token));
  }
}
