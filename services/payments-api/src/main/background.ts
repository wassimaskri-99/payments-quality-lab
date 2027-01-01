import type { FastifyBaseLogger } from 'fastify';
import { loggableId } from '../infrastructure/logging/request-line.js';
import { startRelayLoop } from '../infrastructure/messaging/relay-loop.js';
import { failureReason } from '../infrastructure/messaging/failure-reason.js';
import { type RunningLoop, startPassLoop } from '../infrastructure/pass-loop.js';
import { startPurge } from '../infrastructure/purge-schedule.js';
import { systemClock } from '../infrastructure/system/system.js';
import type { AppConfig } from './config.js';
import type { Container } from './container.js';

const MAX_RELAY_PAUSE_MS = 5_000;
/** Prometheus usually reads every 15 to 60 s, and the alerts wait for minutes. */
const WATCH_INTERVAL_MS = 60_000;
const DAY_MS = 86_400_000;

/** How a pass is told in the logs. */
interface Reconciled {
  readonly what: 'pay-in' | 'refund';
  readonly abandoned: string;
}
const PAYINS: Reconciled = { what: 'pay-in', abandoned: 'pay-ins without a result for 7 days, not read any more' };
const REFUNDS: Reconciled = {
  what: 'refund',
  abandoned: 'refunds without a result, not asked any more: look at them in the dashboard of Mangopay',
};

/** Asks Mangopay about the operations without a result, pass after pass (docs/adr/0013, 0015). */
function startReconciliation(
  reconcile: Pick<Container['reconcilePayins'] | Container['reconcileRefunds'], 'execute'>,
  { what, abandoned: abandonedMessage }: Reconciled,
  { intervalMs, log }: { readonly intervalMs: number; readonly log: FastifyBaseLogger },
): RunningLoop {
  const idName = what === 'pay-in' ? 'payinId' : 'refundId';
  return startPassLoop({
    intervalMs,
    pass: async stop => {
      const { requestId, settled, failures, unknown, abandoned } = await reconcile.execute(stop);
      for (const { id, error } of failures) {
        log.warn(
          { requestId, [idName]: id, reason: failureReason(error), unknownAtMangopay: unknown },
          `${what} not reconciled, next try later`,
        );
      }
      if (settled > 0) log.info({ requestId, settled }, `${what}s settled without a notification`);
      if (abandoned > 0) log.warn({ abandoned }, abandonedMessage);
    },
    onError: error => log.warn({ reason: failureReason(error) }, `reconciliation of ${what}s failed, next try later`),
  });
}

export interface BackgroundWork {
  /** The API is stopping: nothing else is reconciled while the last requests are answered. */
  readonly beginStop: () => void;
  /** Stops everything; resolves once what was begun is finished. */
  readonly stop: () => Promise<void>;
}

/** Returns the functions that stop them. */
function startPurges(c: Container, cfg: AppConfig, log: FastifyBaseLogger): readonly (() => void)[] {
  const purge = (what: string, run: () => Promise<number>) =>
    startPurge({
      purge: run,
      intervalMs: cfg.idempotency.purgeIntervalMs,
      onPurged: deleted => log.info({ deleted }, `expired ${what} purged`),
      onError: err => log.warn({ err }, `purge of ${what} failed, next try at the next interval`),
    });
  const now = () => systemClock.now();
  return [
    purge('sessions', () => c.storage.sessions.purgeExpired(now())),
    purge('sign-in attempts', () => c.storage.attempts.purgeExpired(now())),
    purge('idempotency keys', () => c.idempotency.purgeExpired()),
    purge('webhook receipts and published events', () =>
      c.storage.purgeEvents(new Date(now().getTime() - cfg.outbox.retentionDays * DAY_MS)),
    ),
  ];
}

/** What Prometheus is told without any request: the dashboard, and the outbox, also when no relay does it. Nothing without METRICS_PORT. */
function startWatch(c: Container, log: FastifyBaseLogger): readonly RunningLoop[] {
  if (!c.prometheus) return [];
  const watch = (what: string, pass: () => Promise<void>) =>
    startPassLoop({
      intervalMs: WATCH_INTERVAL_MS,
      pass,
      onError: error => log.warn({ reason: failureReason(error) }, `${what} not read for the metrics, next try soon`),
    });
  const { watchDashboard, watchOutbox } = c;
  return [
    watch('dashboard', () => watchDashboard.execute()),
    ...(watchOutbox ? [watch('outbox', () => watchOutbox.execute())] : []),
  ];
}

/** Work that no request asks for: relay of the outbox, reconciliation of pay-ins and refunds, metrics of the dashboard, purges. */
export function startBackgroundWork(c: Container, cfg: AppConfig, log: FastifyBaseLogger): BackgroundWork {
  const loop = { intervalMs: cfg.payinReconcileIntervalMs, log };
  const loops = [
    ...startWatch(c, log),
    startReconciliation(c.reconcilePayins, PAYINS, loop),
    startReconciliation(c.reconcileRefunds, REFUNDS, loop),
  ];
  const stopLoops = () => loops.forEach(({ stop }) => stop());
  const stopPurges = startPurges(c, cfg, log);
  const { relayOutbox } = c;
  const stopRelay =
    relayOutbox &&
    startRelayLoop({
      relay: () => relayOutbox.execute(),
      intervalMs: cfg.outbox.pollIntervalMs,
      maxPauseMs: MAX_RELAY_PAUSE_MS,
      // the id comes from a caller of the webhook: not written when it does not look like one
      onFailure: ({ resourceId, ...failure }) =>
        log.warn({ ...failure, resourceId: loggableId(resourceId) }, 'outbox not published, next try soon'),
    });
  return {
    beginStop: stopLoops,
    stop: async () => {
      for (const stop of stopPurges) stop();
      stopLoops();
      // the operations being settled and the running batch are finished before the connections close
      await Promise.all([...loops.map(({ ended }) => ended), stopRelay?.()]);
    },
  };
}
