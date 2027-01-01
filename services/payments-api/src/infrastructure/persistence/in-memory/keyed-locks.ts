/** One holder at a time for each key, first come, first served: the row locks of this process. */
export class KeyedLocks {
  private readonly last = new Map<string, Promise<void>>();

  /** Resolves once the key is free, with the function that frees it again. */
  async acquire(key: string): Promise<() => void> {
    const previous = this.last.get(key);
    let release!: () => void;
    const held = new Promise<void>(resolve => (release = resolve));
    this.last.set(key, held);
    await previous;
    return () => {
      if (this.last.get(key) === held) this.last.delete(key);
      release();
    };
  }
}
