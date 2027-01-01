import { setTimeout as pause } from 'node:timers/promises';

export interface PassLoop {
  /** One pass; should end early once `stop` is aborted. */
  readonly pass: (stop: AbortSignal) => Promise<void>;
  /** Pause between the end of a pass and the start of the next one: two passes never overlap. */
  readonly intervalMs: number;
  readonly onError: (error: unknown) => void;
}

export interface RunningLoop {
  /** Nothing new is begun from now on. */
  readonly stop: () => void;
  /** Resolves once the loop is stopped and what it had begun is finished. */
  readonly ended: Promise<void>;
}

/** Runs `pass` now, then again and again, also after a failure, until it is stopped. */
export function startPassLoop({ pass, intervalMs, onError }: PassLoop): RunningLoop {
  const stopping = new AbortController();
  const { signal } = stopping;
  const run = async () => {
    while (!signal.aborted) {
      await pass(signal).catch(onError);
      // ref: false = never keeps the process alive; rejects when the signal is aborted, at once
      await pause(intervalMs, undefined, { signal, ref: false }).catch(() => undefined);
    }
  };
  return { stop: () => stopping.abort(), ended: run() };
}
