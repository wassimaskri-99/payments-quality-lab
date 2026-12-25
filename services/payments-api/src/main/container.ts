import { CreatePayer } from '../application/use-cases/create-payer.js';
import { CreatePayin } from '../application/use-cases/create-payin.js';
import { GetPayer } from '../application/use-cases/get-payer.js';
import { GetPayin } from '../application/use-cases/get-payin.js';
import { ReceiveProviderNotification } from '../application/use-cases/receive-provider-notification.js';
import { RelayOutbox } from '../application/use-cases/relay-outbox.js';
import { type Codec, LeasedIdempotencyStore } from '../infrastructure/idempotency/leased-idempotency-store.js';
import { payinResponseCodec } from '../infrastructure/idempotency/payin-response.codec.js';
import { payerResponseCodec } from '../infrastructure/idempotency/payer-response.codec.js';
import { MangopayClient } from '../infrastructure/mangopay/mangopay-client.js';
import { MangopayPayinGateway } from '../infrastructure/mangopay/mangopay-payin-gateway.js';
import { MangopayGateway } from '../infrastructure/mangopay/mangopay-gateway.js';
import { createEventPublisher } from '../infrastructure/messaging/publishers.js';
import { noopMetrics } from '../infrastructure/metrics/noop-metrics.js';
import type { OnStorageProblem } from '../infrastructure/persistence/postgres/postgres-database.js';
import { randomIds, sleep, systemClock } from '../infrastructure/system/system.js';
import type { AppConfig } from './config.js';
import { createStorage } from './storage.js';

/** Composition root: picks the adapters for each port and builds the use cases. */
export function buildContainer(cfg: AppConfig, onStorageProblem: OnStorageProblem) {
  const publisher = createEventPublisher(cfg.kafka);
  const storage = createStorage(cfg.database, publisher, onStorageProblem);
  const { payers, pendingEvents } = storage;
  // one table of keys for every operation: a key used for a payer is refused for a pay-in
  const idempotencyFor = <T>(codec: Codec<T>) =>
    new LeasedIdempotencyStore<T>({
      records: storage.idempotencyRecords,
      codec,
      clock: systemClock,
      sleep,
      policy: cfg.idempotency,
    });
  const idempotency = idempotencyFor(payerResponseCodec);
  const mangopay = new MangopayClient(cfg.provider, { clock: systemClock, sleep });
  const payinProvider = new MangopayPayinGateway(mangopay, cfg.provider.walletId);
  const { unitOfWork } = storage;
  const shared = { payers, clock: systemClock, ids: randomIds };
  return {
    payers,
    storage,
    idempotency,
    publisher,
    createPayer: new CreatePayer({ ...shared, provider: new MangopayGateway(mangopay), idempotency }),
    createPayin: new CreatePayin({
      ...shared,
      unitOfWork,
      provider: payinProvider,
      idempotency: idempotencyFor(payinResponseCodec),
      returnOrigins: cfg.returnOrigins,
    }),
    getPayin: new GetPayin(unitOfWork),
    getPayer: new GetPayer(payers),
    receiveNotification: new ReceiveProviderNotification(unitOfWork, payinProvider, systemClock),
    relayOutbox:
      pendingEvents &&
      new RelayOutbox({ pendingEvents, publisher, metrics: noopMetrics, batchSize: cfg.outbox.batchSize }),
  };
}

export type Container = ReturnType<typeof buildContainer>;
