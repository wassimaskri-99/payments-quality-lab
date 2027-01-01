// main/: the only place of ledger-worker that reads process.env. Everything is validated once, at start-up.
export interface KafkaConfig {
  readonly brokers: readonly string[];
  readonly topic: string;
  readonly group: string;
}

export interface WorkerConfig {
  readonly kafka: KafkaConfig;
  readonly port: number;
  readonly host: string;
  /** Port of GET /metrics, inside only; undefined = not exposed. */
  readonly metricsPort: number | undefined;
  /** undefined = PERSISTENCE=memory */
  readonly database: LedgerDatabaseConfig | undefined;
}

export interface LedgerDatabaseConfig {
  readonly host: string;
  readonly port: number;
  readonly database: string;
  readonly user: string;
  readonly password: string;
  readonly timeoutMs: number;
}

type Env = Readonly<Record<string, string | undefined>>;

// Kafka topic and group names allow [a-zA-Z0-9._-]; 40 characters leave room for the topic and its ".dlq"
const PREFIX = /^[a-zA-Z0-9._-]{0,40}$/;

function int(env: Env, name: string, fallback: number, min: number, max: number): number {
  const raw = env[name];
  if (raw === undefined || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${name} must be an integer between ${min} and ${max}, got "${raw}"`);
  }
  return value;
}

/** PERSISTENCE=memory or postgres: the same names as payments-api, the defaults of the ledger. */
function database(env: Env): LedgerDatabaseConfig | undefined {
  const persistence = env['PERSISTENCE'] ?? 'memory';
  if (persistence !== 'memory' && persistence !== 'postgres') {
    throw new Error(`PERSISTENCE must be memory or postgres, got "${persistence}"`);
  }
  if (persistence === 'memory') return undefined;
  if (!env['DB_PASSWORD']) throw new Error('PERSISTENCE=postgres needs DB_PASSWORD (role ledger_app)');
  return {
    host: env['DB_HOST'] ?? '127.0.0.1',
    port: int(env, 'DB_PORT', 5432, 1, 65_535),
    database: env['DB_NAME'] ?? 'ledger',
    user: env['DB_USER'] ?? 'ledger_app',
    password: env['DB_PASSWORD'],
    timeoutMs: int(env, 'DB_QUERY_TIMEOUT_MS', 2000, 50, 30_000),
  };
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

/** What the replay of the rejected messages needs too: it has no database. */
export function loadKafkaConfig(env: Env = process.env): KafkaConfig {
  const p = prefix(env);
  return {
    brokers: brokers(env),
    topic: p + (env['KAFKA_TOPIC'] ?? 'payments.events'),
    group: p + (env['KAFKA_GROUP'] ?? 'ledger-worker'),
  };
}

function metricsPort(env: Env, port: number): number | undefined {
  if (!env['METRICS_PORT']) return undefined;
  const metrics = int(env, 'METRICS_PORT', 0, 1, 65_535);
  if (metrics === port) throw new Error(`METRICS_PORT must not be WORKER_PORT (${port})`);
  return metrics;
}

export function loadWorkerConfig(env: Env = process.env): WorkerConfig {
  const port = int(env, 'WORKER_PORT', 3100, 1, 65_535);
  return {
    kafka: loadKafkaConfig(env),
    port,
    metricsPort: metricsPort(env, port),
    host: env['WORKER_HOST'] ?? '127.0.0.1',
    database: database(env),
  };
}
