import type { KeyedLocks } from './keyed-locks.js';

/** What one unit of work must undo if it fails, and the locks it keeps until its end. */
export class Journal {
  private readonly undoSteps: (() => void)[] = [];
  private readonly held = new Map<string, Promise<() => void>>();

  constructor(private readonly locks: KeyedLocks) {}

  /** Waits until this unit of work holds the key; asking again for a key already held, or waited for, is fine. */
  async lock(key: string): Promise<void> {
    const held = this.held.get(key) ?? this.locks.acquire(key);
    this.held.set(key, held);
    await held;
  }

  onRollback(undo: () => void): void {
    this.undoSteps.push(undo);
  }

  rollback(): void {
    for (const undo of this.undoSteps.reverse()) undo();
  }

  releaseLocks(): void {
    for (const held of this.held.values()) void held.then(release => release()); // also one still waited for
  }
}
