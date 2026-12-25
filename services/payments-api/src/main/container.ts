import { randomUUID } from 'node:crypto';
import { CatchUpPayin } from '../application/use-cases/catch-up-payin.js';
import { CreateAccount } from '../application/use-cases/create-account.js';
import { CreatePayer } from '../application/use-cases/create-payer.js';
import { CreatePayin } from '../application/use-cases/create-payin.js';
import { GetPayer } from '../application/use-cases/get-payer.js';
import { GetPayin } from '../application/use-cases/get-payin.js';
import { ReceiveProviderNotification } from '../application/use-cases/receive-provider-notification.js';
import { ReconcilePayins } from '../application/use-cases/reconcile-payins.js';
import { RelayOutbox } from '../application/use-cases/relay-outbox.js';
import { SettlePayin } from '../application/use-cases/settle-payin.js';
import { type Codec, LeasedIdempotencyStore } from '../infrastructure/idempotency/leased-idempotency-store.js';
import { payinResponseCodec } from '../infrastructure/idempotency/payin-response.codec.js';
import { payerResponseCodec } from '../infrastructure/idempotency/payer-response.codec.js';
import { MangopayClient } from '../infrastructure/mangopay/mangopay-client.js';
import { MangopayPayinGateway } from '../infrastructure/mangopay/mangopay-payin-gateway.js';
import { MangopayGateway } from '../infrastructure/mangopay/mangopay-gateway.js';
import { createEventPublisher } from '../infrastructure/messaging/publishers.js';
import { noopMetrics } from '../infrastructure/metrics/noop-metrics.js';
import { ScryptPasswordHasher } from '../infrastructure/security/scrypt-password-hasher.js';
import type { PaymentProvider } from '../application/ports/payment-provider.js';
import type { UnitOfWork } from '../application/ports/unit-of-work.js';
import { randomIds, sleep, systemClock } from '../infrastructure/system/system.js';
import type { Alerts } from './alerts.js';
import type { AppConfig } from './config.js';
import { createStorage, type Storage } from './storage.js';

/** One table of keys for every operation: a key used for a payer is refused for a pay-in. */
const idempotencyFor = <T>(codec: Codec<T>, { idempotencyRecords }: Storage, { idempotency }: AppConfig) =>
  new LeasedIdempotencyStore<T>({ records: idempotencyRecords, codec, clock: systemClock, sleep, policy: idempotency });

/** Reads a result that nobody waits for: one attempt, because the reconciliation comes back later by itself. */
function buildSettlePayin({ provider }: AppConfig, unitOfWork: UnitOfWork): SettlePayin {
  const client = new MangopayClient({ ...provider, maxAttempts: 1 }, { clock: systemClock, sleep });
  const gateway = new MangopayPayinGateway(client, provider.walletId);
  return new SettlePayin({ unitOfWork, provider: gateway, clock: systemClock });
}

/** The use cases of the people who sign in (docs/adr/0014-accounts-sessions-authorisation.md). */
const buildAccounts = (cfg: AppConfig, storage: Storage, provider: PaymentProvider) => ({
  createAccount: new CreateAccount({
    provider,
    hasher: new ScryptPasswordHasher(),
    accounts: storage.accounts,
    unitOfWork: storage.unitOfWork,
    idempotency: idempotencyFor(payerResponseCodec, storage, cfg),
    clock: systemClock,
    ids: randomIds,
  }),
});

/** Composition root: picks the adapters for each port and builds the use cases. */
export function buildContainer(cfg: AppConfig, alerts: Alerts) {
  const publisher = createEventPublisher(cfg.kafka);
  const storage = createStorage(cfg.database, publisher, alerts.onStorageProblem);
  const { payers, pendingEvents } = storage;
  const idempotency = idempotencyFor(payerResponseCodec, storage, cfg);
  const mangopay = new MangopayClient(cfg.provider, { clock: systemClock, sleep });
  const payinProvider = new MangopayPayinGateway(mangopay, cfg.provider.walletId);
  const { unitOfWork } = storage;
  const settlePayin = buildSettlePayin(cfg, unitOfWork);
  const payerProvider = new MangopayGateway(mangopay);
  const shared = { payers, clock: systemClock, ids: randomIds };
  return {
    payers,
    storage,
    idempotency,
    publisher,
    createPayer: new CreatePayer({ ...shared, provider: payerProvider, idempotency }),
    ...buildAccounts(cfg, storage, payerProvider),
    createPayin: new CreatePayin({
      ...shared,
      unitOfWork,
      provider: payinProvider,
      idempotency: idempotencyFor(payinResponseCodec, storage, cfg),
      returnOrigins: cfg.returnOrigins,
      catchUpPayin: new CatchUpPayin({ unitOfWork, settlePayin, onFailure: alerts.onCatchUpFailure }),
    }),
    getPayin: new GetPayin(unitOfWork),
    getPayer: new GetPayer(payers),
    receiveNotification: new ReceiveProviderNotification({
      unitOfWork,
      provider: payinProvider,
      clock: systemClock,
      onUnknownSuccess: alerts.onUnknownSuccess,
    }),
    reconcilePayins: new ReconcilePayins({ unitOfWork, settlePayin, clock: systemClock, newRequestId: randomUUID }),
    relayOutbox:
      pendingEvents &&
      new RelayOutbox({ pendingEvents, publisher, metrics: noopMetrics, batchSize: cfg.outbox.batchSize }),
  };
}

export type Container = ReturnType<typeof buildContainer>;
