import type { CountedAttempts, LoginAttempts } from '../../../application/ports/login-attempts.js';

/** Attempts of one process (PERSISTENCE=memory): atomic because no method awaits. Bounded by the purge. */
export class InMemoryLoginAttempts implements LoginAttempts {
  private readonly counted = new Map<string, CountedAttempts>();

  count(emailHash: string, now: Date, windowMs: number): Promise<CountedAttempts> {
    const current = this.counted.get(emailHash);
    const next =
      current && current.until > now
        ? { attempts: current.attempts + 1, until: current.until }
        : { attempts: 1, until: new Date(now.getTime() + windowMs) };
    this.counted.set(emailHash, next);
    return Promise.resolve(next);
  }

  forget(emailHash: string): Promise<void> {
    this.counted.delete(emailHash);
    return Promise.resolve();
  }

  purgeExpired(now: Date): Promise<number> {
    const over = [...this.counted].filter(([, { until }]) => until <= now);
    for (const [emailHash] of over) this.counted.delete(emailHash);
    return Promise.resolve(over.length);
  }
}
