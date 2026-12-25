import type { FastifyBaseLogger } from 'fastify';
import { startRelayLoop } from '../infrastructure/messaging/relay-loop.js';
import { failureReason } from '../infrastructure/messaging/failure-reason.js';
import { type RunningLoop, startPassLoop } from '../infrastructure/pass-loop.js';
import { startPurge } from '../infrastructure/purge-schedule.js';
import { systemClock } from '../infrastructure/system/system.js';
import type { AppConfig } from './config.js';
import type { Container } from './container.js';

const MAX_RELAY_PAUSE_MS = 5_000;
const DAY_MS = 86_400_000;

/** Reads at Mangopay the pay-ins without a result, pass after pass (docs/adr/0013). */
function startReconciliation({ reconcilePayins }: Container, intervalMs: number, log: FastifyBaseLogger): RunningLoop {
  return startPassLoop({
    intervalMs,
    pass: async stop => {
      const { requestId, settled, failures, unknown, abandoned } = await reconcilePayins.execute(stop);
      for (const { payinId, error } of failures) {
        log.warn(
          { requestId, payinId, reason: failureReason(error), unknownAtMangopay: unknown },
          'pay-in not reconciled, next try later',
        );
      }
      if (settled > 0) log.info({ requestId, settled }, 'pay-ins settled without a notification');
      if (abandoned > 0) log.warn({ abandoned }, 'pay-ins without a result for 7 days, not read any more');
    },
    onError: error => log.warn({ reason: failureReason(error) }, 'reconciliation of pay-ins failed, next try later'),
  });
}

export interface BackgroundWork {
  /** The API is stopping: no other pay-in is reconciled while the last requests are answered. */
  readonly beginStop: () => void;
  /** Stops everything; resolves once what was begun is finished. */
  readonly stop: () => Promise<void>;
}

/** Work that no request asks for: relay of the outbox, reconciliation of pay-ins, purges. */
export function startBackgroundWork(c: Container, cfg: AppConfig, log: FastifyBaseLogger): BackgroundWork {
  const reconciliation = startReconciliation(c, cfg.payinReconcileIntervalMs, log);
  const purge = (what: string, run: () => Promise<number>) =>
    startPurge({
      purge: run,
      intervalMs: cfg.idempotency.purgeIntervalMs,
      onPurged: deleted => log.info({ deleted }, `expired ${what} purged`),
      onError: err => log.warn({ err }, `purge of ${what} failed, next try at the next interval`),
    });
  const now = () => systemClock.now();
  const stopPurges = [
    purge('sessions', () => c.storage.sessions.purgeExpired(now())),
    purge('sign-in attempts', () => c.storage.attempts.purgeExpired(now())),
    purge('idempotency keys', () => c.idempotency.purgeExpired()),
    purge('webhook receipts and published events', () =>
      c.storage.purgeEvents(new Date(now().getTime() - cfg.outbox.retentionDays * DAY_MS)),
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
  return {
    beginStop: reconciliation.stop,
    stop: async () => {
      for (const stop of stopPurges) stop();
      reconciliation.stop();
      // the pay-in being settled and the running batch are finished before the connections close
      await Promise.all([reconciliation.ended, stopRelay?.()]);
    },
  };
}
