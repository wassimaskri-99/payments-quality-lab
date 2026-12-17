import { CreatePayer } from '../application/use-cases/create-payer.js';
import { GetPayer } from '../application/use-cases/get-payer.js';
import { ReceiveProviderNotification } from '../application/use-cases/receive-provider-notification.js';
import type { Payer } from '../domain/payer/payer.js';
import { InMemoryIdempotencyStore } from '../infrastructure/idempotency/in-memory-idempotency-store.js';
import { MangopayClient } from '../infrastructure/mangopay/mangopay-client.js';
import { MangopayGateway } from '../infrastructure/mangopay/mangopay-gateway.js';
import { createEventPublisher } from '../infrastructure/messaging/publishers.js';
import { InMemoryPayerRepository } from '../infrastructure/persistence/in-memory-payer-repository.js';
import { randomIds, systemClock } from '../infrastructure/system/system.js';
import type { AppConfig } from './config.js';

/** Composition root: picks the adapters for each port and builds the use cases. */
export function buildContainer(cfg: AppConfig) {
  const payers = new InMemoryPayerRepository();
  const publisher = createEventPublisher(cfg.kafka);
  const provider = new MangopayGateway(new MangopayClient(cfg.provider, systemClock));
  return {
    payers,
    publisher,
    createPayer: new CreatePayer({
      provider,
      payers,
      idempotency: new InMemoryIdempotencyStore<Payer>(),
      clock: systemClock,
      ids: randomIds,
    }),
    getPayer: new GetPayer(payers),
    receiveNotification: new ReceiveProviderNotification(publisher, systemClock),
  };
}

export type Container = ReturnType<typeof buildContainer>;
