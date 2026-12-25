import { CreatePayer } from '../application/use-cases/create-payer.js';
import { GetPayer } from '../application/use-cases/get-payer.js';
import { ReceiveProviderNotification } from '../application/use-cases/receive-provider-notification.js';
import { RelayOutbox } from '../application/use-cases/relay-outbox.js';
import { LeasedIdempotencyStore } from '../infrastructure/idempotency/leased-idempotency-store.js';
import { payerResponseCodec } from '../infrastructure/idempotency/payer-response.codec.js';
import { MangopayClient } from '../infrastructure/mangopay/mangopay-client.js';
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
  const idempotency = new LeasedIdempotencyStore({
    records: storage.idempotencyRecords,
    codec: payerResponseCodec,
    clock: systemClock,
    sleep,
    policy: cfg.idempotency,
  });
  const provider = new MangopayGateway(new MangopayClient(cfg.provider, systemClock));
  return {
    payers,
    storage,
    idempotency,
    publisher,
    createPayer: new CreatePayer({
      provider,
      payers,
      idempotency,
      clock: systemClock,
      ids: randomIds,
    }),
    getPayer: new GetPayer(payers),
    receiveNotification: new ReceiveProviderNotification(storage.unitOfWork, systemClock),
    relayOutbox:
      pendingEvents &&
      new RelayOutbox({ pendingEvents, publisher, metrics: noopMetrics, batchSize: cfg.outbox.batchSize }),
  };
}

export type Container = ReturnType<typeof buildContainer>;
