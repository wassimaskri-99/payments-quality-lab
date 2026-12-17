import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { ProcessPaymentEvent } from '../application/use-cases/process-payment-event.js';
import { Ledger } from '../domain/ledger.js';
import { AjvEventValidator } from '../infrastructure/ajv-event-validator.js';
import { KafkaDeadLetterPublisher } from '../infrastructure/kafka/kafka-dead-letter-publisher.js';
import { KafkaRuntime } from '../infrastructure/kafka/kafka-runtime.js';
import { startLedgerView } from '../interface/http/ledger-view.js';
import { loadWorkerConfig } from './config.js';

// Composition root of ledger-worker.
const cfg = loadWorkerConfig();
const settings = cfg.kafka;
const { port, host } = cfg;
const schemaPath = resolve(__dirname, '../../../../contracts/events/payment-event.schema.json');

const ledger = new Ledger();
const runtime = new KafkaRuntime(settings);
const processEvent = new ProcessPaymentEvent(
  ledger,
  new AjvEventValidator(JSON.parse(readFileSync(schemaPath, 'utf8')) as object),
  new KafkaDeadLetterPublisher(runtime.producer, settings.topic),
);

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => void runtime.stop().then(() => process.exit(0)));
}

runtime
  .start(message => processEvent.execute(message))
  .then(() => {
    startLedgerView(ledger, port, host);
    console.log(`ledger-worker on :${port}, consuming ${settings.topic} as ${settings.group}`);
  })
  .catch((err: unknown) => {
    console.error('ledger-worker failed to start', err);
    process.exit(1);
  });
