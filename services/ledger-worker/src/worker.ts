import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { Kafka, logLevel, KafkaMessage } from 'kafkajs';
import Ajv from 'ajv';
import addFormats from 'ajv-formats';

// ledger-worker: consumes payments.events and keeps a ledger of payment events.
//  - every message is validated against contracts/events/payment-event.schema.json
//  - an invalid message goes to the dead-letter topic (payments.events.dlq) and the worker keeps going
//  - the same eventId twice (Mangopay retry, producer retry, replay) is recorded once
//  - HTTP read-only view for tests and humans: GET /health, /entries?resourceId=..., /stats
const brokers = (process.env.KAFKA_BROKERS ?? 'localhost:9092').split(',');
const TOPIC = process.env.KAFKA_TOPIC ?? 'payments.events';
const DLQ = `${TOPIC}.dlq`;
const GROUP = process.env.KAFKA_GROUP ?? 'ledger-worker';
const PORT = Number(process.env.WORKER_PORT ?? 3100);

interface Entry {
  eventId: string;
  type: string;
  resourceId: string;
  occurredAt: string;
  partition: number;
  offset: string;
}

const schema = JSON.parse(readFileSync('contracts/events/payment-event.schema.json', 'utf8'));
const ajv = new Ajv({ allErrors: true });
addFormats(ajv);
const isValidEvent = ajv.compile(schema);

const entries: Entry[] = [];
const seen = new Set<string>();
const stats = { processed: 0, duplicates: 0, deadLettered: 0 };

const kafka = new Kafka({ clientId: 'ledger-worker', brokers, logLevel: logLevel.WARN });
const consumer = kafka.consumer({ groupId: GROUP });
const dlqProducer = kafka.producer({ idempotent: true, maxInFlightRequests: 1 });

function parse(message: KafkaMessage): { event?: any; error?: string } {
  let event: any;
  try {
    event = JSON.parse(message.value?.toString() ?? '');
  } catch {
    return { error: 'invalid JSON' };
  }
  if (!isValidEvent(event)) return { error: ajv.errorsText(isValidEvent.errors) };
  if (message.key?.toString() !== (event as { resourceId: string }).resourceId) return { error: 'message key must equal resourceId' };
  return { event };
}

async function deadLetter(message: KafkaMessage, partition: number, error: string) {
  await dlqProducer.send({
    topic: DLQ,
    messages: [
      {
        key: message.key,
        value: message.value,
        headers: { error, 'original-topic': TOPIC, 'original-partition': String(partition), 'original-offset': message.offset },
      },
    ],
  });
  stats.deadLettered++;
}

async function ensureTopics() {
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

async function start() {
  await ensureTopics();
  await dlqProducer.connect();
  await consumer.connect();
  await consumer.subscribe({ topic: TOPIC, fromBeginning: true });
  await consumer.run({
    eachMessage: async ({ partition, message }) => {
      const { event, error } = parse(message);
      if (error) return deadLetter(message, partition, error);
      if (seen.has(event.eventId)) {
        stats.duplicates++;
        return;
      }
      seen.add(event.eventId);
      entries.push({ eventId: event.eventId, type: event.type, resourceId: event.resourceId, occurredAt: event.occurredAt, partition, offset: message.offset });
      stats.processed++;
    },
  });

  createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (url.pathname === '/health') return send(200, { status: 'ok' });
    if (url.pathname === '/stats') return send(200, stats);
    if (url.pathname === '/entries') {
      const rid = url.searchParams.get('resourceId');
      return send(200, rid ? entries.filter(e => e.resourceId === rid) : entries);
    }
    send(404, { code: 'NOT_FOUND', message: 'unknown route' });
  }).listen(PORT, '127.0.0.1', () => console.log(`ledger-worker on :${PORT}, consuming ${TOPIC} as ${GROUP}`));
}

for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.once(sig, async () => {
    await consumer.disconnect().catch(() => undefined);
    await dlqProducer.disconnect().catch(() => undefined);
    process.exit(0);
  });
}

start().catch(err => {
  console.error('ledger-worker failed to start', err);
  process.exit(1);
});
