export interface RelayLoop {
  /** Publishes one batch. */
  readonly relay: () => Promise<{ readonly published: number; readonly failure?: string }>;
  /** Pause when there is nothing to publish; doubled after each failure in a row, up to maxPauseMs. */
  readonly intervalMs: number;
  readonly maxPauseMs: number;
  readonly onFailure: (reason: string) => void;
}

/**
 * Publishes the outbox, batch after batch, without a pause while there is something to publish.
 * Returns the function that stops it: it resolves once the running batch is finished.
 */
export function startRelayLoop(loop: RelayLoop): () => Promise<void> {
  let stopped = false;
  let wakeUp = (): void => undefined;
  let failuresInARow = 0;

  const pause = (ms: number) =>
    new Promise<void>(resolve => {
      const timer = setTimeout(resolve, ms);
      wakeUp = () => {
        clearTimeout(timer);
        resolve();
      };
    });

  const runOnce = async (): Promise<number> => {
    const { published, failure } = await loop
      .relay()
      .catch((error: unknown) => ({ published: 0, failure: error instanceof Error ? error.message : 'unknown error' }));
    if (failure !== undefined) {
      loop.onFailure(failure);
      return Math.min(loop.intervalMs * 2 ** ++failuresInARow, loop.maxPauseMs);
    }
    failuresInARow = 0;
    return published > 0 ? 0 : loop.intervalMs;
  };

  const running = (async () => {
    while (!stopped) {
      const pauseMs = await runOnce();
      if (pauseMs > 0 && !stopped) await pause(pauseMs);
    }
  })();

  return () => {
    stopped = true;
    wakeUp();
    return running;
  };
}
