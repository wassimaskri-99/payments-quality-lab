import { type KafkaClients, KafkaRuntime } from '@ledger-worker/infrastructure/kafka/kafka-runtime';
import { expect, test } from '@playwright/test';

const settings = { brokers: ['127.0.0.1:1'], topic: 'payments.events', group: 'ledger-worker' };

interface Crash {
  readonly payload: { readonly error: Error; readonly restart: boolean };
}

/** The part of kafkajs the runtime uses; `crash` = the consumer stops reading. */
function fakeKafka() {
  let listener: (crash: Crash) => void = () => undefined;
  const nothing = () => Promise.resolve();
  const consumer = {
    events: { CRASH: 'consumer.crash' },
    on: (_name: string, onCrash: typeof listener) => (listener = onCrash),
    connect: nothing,
    disconnect: nothing,
    subscribe: nothing,
    run: nothing,
  };
  const producer = { connect: nothing, disconnect: nothing };
  const admin = { connect: nothing, createTopics: () => Promise.resolve(true), disconnect: nothing };
  const clients = { consumer: () => consumer, producer: () => producer, admin: () => admin };
  return {
    clients: clients as unknown as KafkaClients,
    crash: (error: Error, restart: boolean) => listener({ payload: { error, restart } }),
  };
}

test.describe('KafkaRuntime, when the consumer crashes', () => {
  const start = async () => {
    const kafka = fakeKafka();
    const stops: Error[] = [];
    await new KafkaRuntime(settings, error => stops.push(error), kafka.clients).start(() => Promise.resolve());
    return { kafka, stops };
  };

  test('tells that it reads nothing any more when kafkajs does not restart the consumer', async () => {
    const { kafka, stops } = await start();
    const error = new Error('not authorised to read the topic');
    kafka.crash(error, false);
    expect(stops).toEqual([error]);
  });

  test('says nothing when kafkajs restarts the consumer by itself', async () => {
    const { kafka, stops } = await start();
    kafka.crash(new Error('ledger storage unavailable'), true);
    expect(stops).toEqual([]);
  });
});
