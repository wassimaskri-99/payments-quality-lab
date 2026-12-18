// main/: the only place of ledger-worker that reads process.env. Everything is validated once, at start-up.
export interface WorkerConfig {
  readonly kafka: { readonly brokers: readonly string[]; readonly topic: string; readonly group: string };
  readonly port: number;
  readonly host: string;
}

type Env = Readonly<Record<string, string | undefined>>;

// Kafka topic and group names allow [a-zA-Z0-9._-]; 40 characters leave room for the topic and its ".dlq"
const PREFIX = /^[a-zA-Z0-9._-]{0,40}$/;

function port(env: Env): number {
  const raw = env['WORKER_PORT'];
  if (raw === undefined || raw === '') return 3100;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1 || value > 65_535) {
    throw new Error(`WORKER_PORT must be an integer between 1 and 65535, got "${raw}"`);
  }
  return value;
}

function brokers(env: Env): string[] {
  const list = (env['KAFKA_BROKERS'] ?? 'localhost:9092')
    .split(',')
    .map(b => b.trim())
    .filter(Boolean);
  if (list.length === 0) throw new Error(`KAFKA_BROKERS must list at least one broker, got "${env['KAFKA_BROKERS']}"`);
  return list;
}

/**
 * KAFKA_TOPIC_PREFIX prefixes the topic AND the consumer group: two runs sharing one broker (parallel lanes)
 * neither read each other's events nor steal each other's partitions.
 */
function prefix(env: Env): string {
  const value = env['KAFKA_TOPIC_PREFIX'] ?? '';
  if (!PREFIX.test(value)) throw new Error(`KAFKA_TOPIC_PREFIX must match ${PREFIX.source}, got "${value}"`);
  return value;
}

export function loadWorkerConfig(env: Env = process.env): WorkerConfig {
  const p = prefix(env);
  return {
    kafka: {
      brokers: brokers(env),
      topic: p + (env['KAFKA_TOPIC'] ?? 'payments.events'),
      group: p + (env['KAFKA_GROUP'] ?? 'ledger-worker'),
    },
    port: port(env),
    host: env['WORKER_HOST'] ?? '127.0.0.1',
  };
}
