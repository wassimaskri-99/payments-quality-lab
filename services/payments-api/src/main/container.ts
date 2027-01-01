import { randomUUID } from 'node:crypto';
import { CatchUpPayin } from '../application/use-cases/catch-up-payin.js';
import { ChangePassword } from '../application/use-cases/change-password.js';
import { ComparePassword } from '../application/use-cases/compare-password.js';
import { CreateAccount } from '../application/use-cases/create-account.js';
import { CreatePayer } from '../application/use-cases/create-payer.js';
import { CreatePayin } from '../application/use-cases/create-payin.js';
import { CreateRefund } from '../application/use-cases/create-refund.js';
import { ReceiveRefundNotification } from '../application/use-cases/receive-refund-notification.js';
import { ReceiveUnknownRefund } from '../application/use-cases/receive-unknown-refund.js';
import { ReconcileRefunds } from '../application/use-cases/reconcile-refunds.js';
import { SettleRefund } from '../application/use-cases/settle-refund.js';
import { SendRefund } from '../application/use-cases/send-refund.js';
import { GetPayer } from '../application/use-cases/get-payer.js';
import { GetPayin } from '../application/use-cases/get-payin.js';
import { GetPayinDetails } from '../application/use-cases/get-payin-details.js';
import { ListAllPayins } from '../application/use-cases/list-all-payins.js';
import { ListPayers } from '../application/use-cases/list-payers.js';
import { ListPayins } from '../application/use-cases/list-payins.js';
import { ReceiveProviderNotification } from '../application/use-cases/receive-provider-notification.js';
import { ReconcilePayins } from '../application/use-cases/reconcile-payins.js';
import { RelayOutbox } from '../application/use-cases/relay-outbox.js';
import { WatchDashboard } from '../application/use-cases/watch-dashboard.js';
import { WatchOutbox } from '../application/use-cases/watch-outbox.js';
import { OpenSession } from '../application/use-cases/open-session.js';
import { ReadDashboard } from '../application/use-cases/read-dashboard.js';
import { ReadSession } from '../application/use-cases/read-session.js';
import { SettlePayin } from '../application/use-cases/settle-payin.js';
import { SignIn } from '../application/use-cases/sign-in.js';
import { SignOut } from '../application/use-cases/sign-out.js';
import { SyncAdmins } from '../application/use-cases/sync-admins.js';
import { type Codec, LeasedIdempotencyStore } from '../infrastructure/idempotency/leased-idempotency-store.js';
import { payinResponseCodec } from '../infrastructure/idempotency/payin-response.codec.js';
import { payerResponseCodec } from '../infrastructure/idempotency/payer-response.codec.js';
import { HttpLedgerReader } from '../infrastructure/ledger/http-ledger-reader.js';
import { MangopayClient } from '../infrastructure/mangopay/mangopay-client.js';
import { MangopayPayinGateway } from '../infrastructure/mangopay/mangopay-payin-gateway.js';
import { MangopayRefundGateway } from '../infrastructure/mangopay/mangopay-refund-gateway.js';
import { MangopayGateway } from '../infrastructure/mangopay/mangopay-gateway.js';
import { createEventPublisher } from '../infrastructure/messaging/publishers.js';
import { MeteredUnitOfWork } from '../infrastructure/metrics/metered-unit-of-work.js';
import { noopMetrics } from '../infrastructure/metrics/noop-metrics.js';
import { PrometheusMetrics } from '../infrastructure/metrics/prometheus-metrics.js';
import { ScryptPasswordHasher } from '../infrastructure/security/scrypt-password-hasher.js';
import type { PaymentEventPublisher } from '../application/ports/event-publisher.js';
import type { Metrics } from '../application/ports/metrics.js';
import type { PaymentProvider } from '../application/ports/payment-provider.js';
import { randomIds, randomToken, sleep, systemClock } from '../infrastructure/system/system.js';
import type { Alerts } from './alerts.js';
import type { AppConfig } from './config.js';
import { hasEventBus } from './event-bus.js';
import { createStorage, type Storage } from './storage.js';
import { untilDone } from './until-done.js';

/** Who hears of what happens: the logs and Prometheus. */
interface Told {
  readonly alerts: Alerts;
  readonly metrics: Metrics;
}

/** One table of keys for every operation: a key used for a payer is refused for a pay-in. */
const idempotencyFor = <T>(codec: Codec<T>, { idempotencyRecords }: Storage, { idempotency }: AppConfig) =>
  new LeasedIdempotencyStore<T>({ records: idempotencyRecords, codec, clock: systemClock, sleep, policy: idempotency });

/** For a result that nobody waits for: one attempt, because the reconciliation comes back later by itself. */
const onceClient = ({ provider }: AppConfig, metrics: Metrics) =>
  new MangopayClient({ ...provider, maxAttempts: 1 }, { clock: systemClock, sleep, metrics });

interface PayinsDeps extends Told {
  readonly mangopay: MangopayClient;
  readonly onceMangopay: MangopayClient;
  readonly refundNotifications: ReceiveRefundNotification;
}

/** Pay-ins: started by a payer, told by Mangopay, or found again later (docs/adr/0006, 0013). */
function buildPayins(cfg: AppConfig, storage: Storage, deps: PayinsDeps) {
  const { mangopay, onceMangopay, refundNotifications, alerts, metrics } = deps;
  const { unitOfWork, payers } = storage;
  const clock = systemClock;
  const provider = new MangopayPayinGateway(mangopay, cfg.provider.walletId);
  const once = new MangopayPayinGateway(onceMangopay, cfg.provider.walletId);
  const settlePayin = new SettlePayin({ unitOfWork, provider: once, clock });
  return {
    createPayin: new CreatePayin({
      ...{ payers, unitOfWork, provider, clock, ids: randomIds },
      idempotency: idempotencyFor(payinResponseCodec, storage, cfg),
      returnOrigins: cfg.returnOrigins,
      catchUpPayin: new CatchUpPayin({ unitOfWork, settlePayin, onFailure: alerts.onCatchUpFailure }),
    }),
    receiveNotification: new ReceiveProviderNotification({
      ...{ unitOfWork, provider, clock, refundNotifications },
      onUnknownSuccess: alerts.onUnknownSuccess,
      onSuccessAfterFailure: alerts.onSuccessAfterFailure,
    }),
    reconcilePayins: new ReconcilePayins({ unitOfWork, settlePayin, metrics, clock, newRequestId: randomUUID }),
  };
}

interface AccountsDeps {
  readonly provider: PaymentProvider;
  readonly alerts: Alerts;
}

/** The use cases of the people who sign in (docs/adr/0014-accounts-sessions-authorisation.md). */
function buildAccounts(cfg: AppConfig, storage: Storage, { provider, alerts }: AccountsDeps) {
  const { accounts, sessions, attempts, unitOfWork } = storage;
  const system = { clock: systemClock, ids: randomIds };
  const syncAdmins = new SyncAdmins({ unitOfWork, ...system });
  const adminsUpToDate = untilDone(async () => alerts.onAdminsStored(await syncAdmins.execute(cfg.accounts.admins)));
  const { sessionTtlMs: ttlMs } = cfg.accounts;
  const openSession = new OpenSession({ sessions, clock: systemClock, newToken: randomToken, ttlMs });
  const hasher = new ScryptPasswordHasher();
  const comparePassword = new ComparePassword({ attempts, hasher, clock: systemClock });
  const idempotency = idempotencyFor(payerResponseCodec, storage, cfg);
  return {
    adminsUpToDate,
    openSession,
    createAccount: new CreateAccount({
      ...{ provider, hasher, comparePassword, accounts, unitOfWork, idempotency, adminsUpToDate },
      ...system,
    }),
    signIn: new SignIn({ accounts, comparePassword, openSession, adminsUpToDate }),
    readSession: new ReadSession({ sessions, clock: systemClock, adminsUpToDate }),
    signOut: new SignOut(sessions),
    changePassword: new ChangePassword({ sessions, unitOfWork, comparePassword, hasher, clock: systemClock }),
  };
}

interface RefundsDeps {
  readonly mangopay: MangopayClient;
  readonly onceMangopay: MangopayClient;
  readonly alerts: Alerts;
}

/** Refunds: asked by an admin, told by Mangopay, or found again later (docs/adr/0015-refunds.md). */
function buildRefunds(
  cfg: AppConfig,
  { unitOfWork, payers }: Storage,
  { mangopay, onceMangopay, alerts }: RefundsDeps,
) {
  const deps = { unitOfWork, payers, clock: systemClock };
  const provider = new MangopayRefundGateway(mangopay);
  const once = new MangopayRefundGateway(onceMangopay);
  const settleRefund = new SettleRefund({
    ...deps,
    provider: once,
    sendRefund: new SendRefund({ ...deps, provider: once }),
  });
  return {
    createRefund: new CreateRefund({
      enabled: cfg.refundsEnabled,
      ...deps,
      sendRefund: new SendRefund({ ...deps, provider }),
      ids: randomIds,
      onUnknownResult: alerts.onUnknownRefund,
    }),
    refundNotifications: new ReceiveRefundNotification({
      unitOfWork,
      provider,
      onSuccessAfterFailure: alerts.onRefundSuccessAfterFailure,
      // anybody can name an unknown id: one call each, Mangopay notifies again if it fails
      unknownRefunds: new ReceiveUnknownRefund({
        unitOfWork,
        provider: once,
        onUnknownSuccess: alerts.onUnknownRefundSuccess,
        onUndecided: alerts.onUndecidedRefund,
      }),
    }),
    reconcileRefunds: new ReconcileRefunds({ ...deps, settleRefund, newRequestId: randomUUID }),
  };
}

/** Longer, and the admin would wait for a number that is only a comparison. */
const LEDGER_TIMEOUT_MS = 2000;

/** Read by an admin, and for the metrics (docs/adr/0018-metrics-and-slo.md). */
function buildDashboard({ ledgerUrl: url }: AppConfig, { figures, pendingEvents }: Storage, { alerts, metrics }: Told) {
  const clock = systemClock;
  const { onLedgerProblem } = alerts;
  const ledger = url === undefined ? undefined : new HttpLedgerReader({ url, timeoutMs: LEDGER_TIMEOUT_MS });
  const readDashboard = new ReadDashboard({ figures, ledger, clock, onLedgerProblem });
  return {
    readDashboard,
    /** undefined = an event never waits (memory). */
    watchOutbox: pendingEvents && new WatchOutbox({ pendingEvents, metrics }),
    watchDashboard: new WatchDashboard({ dashboard: readDashboard, metrics, clock, newRequestId: randomUUID }),
  };
}

/** What a user or an admin reads, without any change. */
const buildReads = ({ unitOfWork, payers }: Storage) => ({
  getPayer: new GetPayer(payers),
  getPayin: new GetPayin(unitOfWork),
  listPayins: new ListPayins(unitOfWork),
  listAllPayins: new ListAllPayins({ unitOfWork, payers }),
  getPayinDetails: new GetPayinDetails({ unitOfWork, payers }),
  listPayers: new ListPayers(payers),
});

/** undefined = no relay: nothing waits (memory), or nothing to publish to. */
const buildRelay = (
  cfg: AppConfig,
  { pendingEvents }: Storage,
  { publisher, metrics }: { readonly publisher: PaymentEventPublisher; readonly metrics: Metrics },
) =>
  pendingEvents && hasEventBus(cfg)
    ? new RelayOutbox({ pendingEvents, publisher, metrics, batchSize: cfg.outbox.batchSize })
    : undefined;

/** What changes of the pay-ins and the refunds is counted where it is stored. */
function buildStorage(cfg: AppConfig, publisher: PaymentEventPublisher, { alerts, metrics }: Told): Storage {
  const storage = createStorage(cfg.database, publisher, alerts.onStorageProblem);
  return { ...storage, unitOfWork: new MeteredUnitOfWork(storage.unitOfWork, metrics) };
}

/** Composition root: picks the adapters for each port and builds the use cases. */
export function buildContainer(cfg: AppConfig, alerts: Alerts) {
  const publisher = createEventPublisher(cfg.kafka);
  const prometheus = cfg.metricsPort === undefined ? undefined : new PrometheusMetrics();
  const metrics = prometheus ?? noopMetrics;
  const told = { alerts, metrics };
  const storage = buildStorage(cfg, publisher, told);
  const { payers } = storage;
  const idempotency = idempotencyFor(payerResponseCodec, storage, cfg);
  const mangopay = new MangopayClient(cfg.provider, { clock: systemClock, sleep, metrics });
  const clients = { mangopay, onceMangopay: onceClient(cfg, metrics) };
  const provider = new MangopayGateway(mangopay);
  const refunds = buildRefunds(cfg, storage, { ...clients, alerts });
  return {
    payers,
    storage,
    idempotency,
    publisher,
    metrics,
    /** undefined = METRICS_PORT is not set: nobody reads the metrics. */
    prometheus,
    createPayer: new CreatePayer({ payers, clock: systemClock, ids: randomIds, provider, idempotency }),
    ...buildAccounts(cfg, storage, { provider, alerts }),
    ...refunds,
    ...buildPayins(cfg, storage, { ...clients, ...told, refundNotifications: refunds.refundNotifications }),
    ...buildReads(storage),
    ...buildDashboard(cfg, storage, told),
    relayOutbox: buildRelay(cfg, storage, { publisher, metrics }),
  };
}

export type Container = ReturnType<typeof buildContainer>;
