import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Kafka, logLevel, type KafkaMessage, type Producer } from 'kafkajs';
import { startHttp } from './http.js';
import { Ledger } from './ledger.js';

// ledger-worker: consumes payments.events into a ledger.
//  - each message is validated against contracts/events/payment-event.schema.json
//  - an invalid message goes to <topic>.dlq with the reason, and the worker keeps going
//  - the same eventId twice (Mangopay retry, producer retry, replay) is recorded once
const brokers = (process.env['KAFKA_BROKERS'] ?? 'localhost:9092').split(',');
const TOPIC = process.env['KAFKA_TOPIC'] ?? 'payments.events';
const DLQ = `${TOPIC}.dlq`;
const GROUP = process.env['KAFKA_GROUP'] ?? 'ledger-worker';
const PORT = Number(process.env['WORKER_PORT'] ?? 3100);
const SCHEMA_PATH = resolve(__dirname, '../../../contracts/events/payment-event.schema.json');

const ledger = new Ledger(JSON.parse(readFileSync(SCHEMA_PATH, 'utf8')) as object);
const kafka = new Kafka({ clientId: 'ledger-worker', brokers, logLevel: logLevel.WARN });
const consumer = kafka.consumer({ groupId: GROUP });
const dlqProducer = kafka.producer({ idempotent: true, maxInFlightRequests: 1 });

async function ensureTopics(): Promise<void> {
  const admin = kafka.admin();
  await admin.connect();
  await admin.createTopics({
    waitForLeaders: true,
    topics: [
      { topic: TOPIC, numPartitions: 3 },
      { topic: DLQ, numPartitions: 1 },
    ],
  });
  await admin.disconnect();
}

async function deadLetter(producer: Producer, message: KafkaMessage, partition: number, reason: string) {
  await producer.send({
    topic: DLQ,
    messages: [
      {
        key: message.key,
        value: message.value,
        headers: {
          error: reason,
          'original-topic': TOPIC,
          'original-partition': String(partition),
          'original-offset': message.offset,
        },
      },
    ],
  });
}

async function start(): Promise<void> {
  await ensureTopics();
  await dlqProducer.connect();
  await consumer.connect();
  await consumer.subscribe({ topic: TOPIC, fromBeginning: true });
  await consumer.run({
    eachMessage: async ({ partition, message }) => {
      const decision = ledger.accept({
        key: message.key?.toString(),
        value: message.value?.toString(),
        partition,
        offset: message.offset,
      });
      if (decision.action === 'dead-letter') await deadLetter(dlqProducer, message, partition, decision.reason);
    },
  });
  startHttp(ledger, PORT);
  console.log(`ledger-worker on :${PORT}, consuming ${TOPIC} as ${GROUP}`);
}

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    void Promise.allSettled([consumer.disconnect(), dlqProducer.disconnect()]).then(() => process.exit(0));
  });
}

start().catch((err: unknown) => {
  console.error('ledger-worker failed to start', err);
  process.exit(1);
});
