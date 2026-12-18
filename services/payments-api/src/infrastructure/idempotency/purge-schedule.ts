export interface PurgeSchedule {
  readonly purge: () => Promise<number>;
  readonly intervalMs: number;
  readonly onPurged: (deleted: number) => void;
  readonly onError: (error: unknown) => void;
}

/** Deletes expired idempotency keys at a fixed interval; returns the function that stops it. */
export function startPurge({ purge, intervalMs, onPurged, onError }: PurgeSchedule): () => void {
  const timer = setInterval(() => void purge().then(onPurged, onError), intervalMs);
  timer.unref(); // never keeps the process alive
  return () => clearInterval(timer);
}
