import type { FastifyBaseLogger } from 'fastify';
import { startRelayLoop } from '../infrastructure/messaging/relay-loop.js';
import { startPurge } from '../infrastructure/purge-schedule.js';
import { systemClock } from '../infrastructure/system/system.js';
import type { AppConfig } from './config.js';
import type { Container } from './container.js';

const MAX_RELAY_PAUSE_MS = 5_000;
const DAY_MS = 86_400_000;

/** Work that no request asks for: relay of the outbox, purges. Returns the function that stops it. */
export function startBackgroundWork(c: Container, cfg: AppConfig, log: FastifyBaseLogger): () => Promise<void> {
  const purge = (what: string, run: () => Promise<number>) =>
    startPurge({
      purge: run,
      intervalMs: cfg.idempotency.purgeIntervalMs,
      onPurged: deleted => log.info({ deleted }, `expired ${what} purged`),
      onError: err => log.warn({ err }, `purge of ${what} failed, next try at the next interval`),
    });
  const stopPurges = [
    purge('idempotency keys', () => c.idempotency.purgeExpired()),
    purge('webhook receipts and published events', () =>
      c.storage.purgeEvents(new Date(systemClock.now().getTime() - cfg.outbox.retentionDays * DAY_MS)),
    ),
  ];
  const { relayOutbox } = c;
  const stopRelay =
    relayOutbox &&
    startRelayLoop({
      relay: () => relayOutbox.execute(),
      intervalMs: cfg.outbox.pollIntervalMs,
      maxPauseMs: MAX_RELAY_PAUSE_MS,
      onFailure: failure => log.warn(failure, 'outbox not published, next try soon'),
    });
  return async () => {
    for (const stop of stopPurges) stop();
    await stopRelay?.(); // the running batch is finished before the connections close
  };
}
