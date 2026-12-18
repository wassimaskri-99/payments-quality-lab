import type { KeyedLocks } from './keyed-locks.js';

/** What one unit of work must undo if it fails, and the locks it keeps until its end. */
export class Journal {
  private readonly undoSteps: (() => void)[] = [];
  private readonly held = new Map<string, () => void>();

  constructor(private readonly locks: KeyedLocks) {}

  async lock(key: string): Promise<void> {
    if (!this.held.has(key)) this.held.set(key, await this.locks.acquire(key));
  }

  onRollback(undo: () => void): void {
    this.undoSteps.push(undo);
  }

  rollback(): void {
    for (const undo of this.undoSteps.reverse()) undo();
  }

  releaseLocks(): void {
    for (const release of this.held.values()) release();
  }
}
