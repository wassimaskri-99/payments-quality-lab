export interface PurgeSchedule {
  readonly purge: () => Promise<number>;
  readonly intervalMs: number;
  readonly onPurged: (deleted: number) => void;
  readonly onError: (error: unknown) => void;
}

/** Deletes expired idempotency keys now, then at a fixed interval; returns the function that stops it. */
export function startPurge({ purge, intervalMs, onPurged, onError }: PurgeSchedule): () => void {
  const run = () => void purge().then(onPurged, onError);
  run();
  const timer = setInterval(run, intervalMs);
  timer.unref(); // never keeps the process alive
  return () => clearInterval(timer);
}
