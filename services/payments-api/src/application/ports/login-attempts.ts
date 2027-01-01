export interface CountedAttempts {
  /** This one included. */
  readonly attempts: number;
  /** End of the window: the next attempt after it is the first of another one. */
  readonly until: Date;
}

/** Attempts to sign in with each e-mail, known or not, in a window that starts with the first of them. */
export interface LoginAttempts {
  /** Counts one more in one step: simultaneous calls, also of several API instances, all get another number. */
  count(emailHash: string, now: Date, windowMs: number): Promise<CountedAttempts>;
  forget(emailHash: string): Promise<void>;
  /** Deletes the windows that are over and returns how many. */
  purgeExpired(now: Date): Promise<number>;
}
