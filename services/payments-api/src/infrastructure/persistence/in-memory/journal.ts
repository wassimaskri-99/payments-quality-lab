/** What to do when the running unit of work ends. */
export class Journal {
  private readonly undoSteps: (() => void)[] = [];
  private readonly commitSteps: (() => void)[] = [];

  onRollback(undo: () => void): void {
    this.undoSteps.push(undo);
  }
  onCommit(step: () => void): void {
    this.commitSteps.push(step);
  }
  commit(): void {
    for (const step of this.commitSteps) step();
  }
  rollback(): void {
    for (const undo of this.undoSteps.reverse()) undo();
  }
}
