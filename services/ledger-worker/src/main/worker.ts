import type { IncomingMessage } from '../application/ports/ports.js';
import { ProcessPaymentEvent } from '../application/use-cases/process-payment-event.js';
import { KafkaDeadLetterPublisher } from '../infrastructure/kafka/kafka-dead-letter-publisher.js';
import { KafkaRuntime } from '../infrastructure/kafka/kafka-runtime.js';
import { InMemoryLedgerRepository } from '../infrastructure/persistence/in-memory-ledger-repository.js';
import { PostgresLedgerRepository } from '../infrastructure/persistence/postgres/postgres-ledger-repository.js';
import { PrometheusMetrics } from '../infrastructure/prometheus-metrics.js';
import { startLedgerView } from '../interface/http/ledger-view.js';
import { listenForMetrics } from '../interface/http/metrics-listener.js';
import { loadWorkerConfig } from './config.js';
import { createEventValidator } from './event-validator.js';

// Composition root of ledger-worker.
const cfg = loadWorkerConfig();
const { kafka, port, host } = cfg;

const postgres = cfg.database && new PostgresLedgerRepository(cfg.database, reason => console.error(reason));
const ledger = postgres ?? new InMemoryLedgerRepository();
const runtime = new KafkaRuntime(kafka, error => {
  // alive without reading, it would answer "ok" to /health while the ledger misses every event: whoever started it must see it
  console.error(`ledger-worker stopped: its consumer cannot go on (${error.message})`);
  process.exit(1);
});
const metrics = new PrometheusMetrics();
const processEvent = new ProcessPaymentEvent({
  ledger,
  validator: createEventValidator(),
  deadLetters: new KafkaDeadLetterPublisher(runtime.producer, kafka.topic),
  metrics,
  clock: { now: () => new Date() },
});

let stopMetrics: (() => void) | undefined;

async function stop(): Promise<void> {
  await runtime.stop(); // the message being processed is finished first
  stopMetrics?.();
  await postgres?.close();
}
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => void stop().then(() => process.exit(0)));
}

/** One JSON line for each event that needs a look: position and request id, never the content of the message. */
async function handle(message: IncomingMessage): Promise<void> {
  const outcome = await processEvent.execute(message);
  if (outcome.action === 'recorded' || outcome.action === 'duplicate') return;
  const { partition, offset, requestId } = message;
  const about =
    outcome.action === 'dead-lettered'
      ? { msg: 'dead letter', reason: outcome.reason }
      : { msg: `${outcome.action} by another event, no second entry` };
  console.error(JSON.stringify({ level: 'warn', ...about, partition, offset, requestId }));
}

runtime
  .start(handle)
  .then(async () => {
    if (cfg.metricsPort !== undefined) stopMetrics = await listenForMetrics(metrics, { port: cfg.metricsPort, host });
    startLedgerView({ ledger, stats: () => processEvent.stats }, port, host);
    const storage = postgres ? 'postgres' : 'memory';
    console.log(`ledger-worker on :${port}, consuming ${kafka.topic} as ${kafka.group}, storage: ${storage}`);
  })
  .catch((err: unknown) => {
    console.error('ledger-worker failed to start', err);
    process.exit(1);
  });
