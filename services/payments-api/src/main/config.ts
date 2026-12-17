// main/: the only place that reads process.env. Everything is validated once, at start-up.
export type ProviderMode = 'mock' | 'sandbox';

export interface AppConfig {
  readonly port: number;
  readonly host: string;
  readonly logging: boolean;
  readonly testHooks: boolean;
  readonly provider: ProviderConfig;
  readonly kafka: KafkaConfig | undefined;
}

export interface ProviderConfig {
  readonly mode: ProviderMode;
  readonly baseUrl: string;
  readonly clientId: string;
  readonly apiKey: string;
  readonly timeoutMs: number;
  readonly maxAttempts: number;
  readonly backoffMs: number;
}

export interface KafkaConfig {
  readonly brokers: readonly string[];
  readonly topic: string;
  readonly publishTimeoutMs: number;
}

type Env = Readonly<Record<string, string | undefined>>;

function int(env: Env, name: string, fallback: number, min: number, max: number): number {
  const raw = env[name];
  if (raw === undefined || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${name} must be an integer between ${min} and ${max}, got "${raw}"`);
  }
  return value;
}

function url(env: Env, name: string, fallback: string): string {
  const value = env[name] ?? fallback;
  try {
    return new URL(value).toString().replace(/\/$/, '');
  } catch {
    throw new Error(`${name} must be a URL, got "${value}"`);
  }
}

function providerConfig(env: Env): ProviderConfig {
  const mode = env['PROVIDER_MODE'] ?? 'mock';
  if (mode !== 'mock' && mode !== 'sandbox') throw new Error(`PROVIDER_MODE must be mock or sandbox, got "${mode}"`);
  const clientId = env['MANGOPAY_CLIENT_ID'];
  const apiKey = env['MANGOPAY_API_KEY'];
  if (mode === 'sandbox' && (!clientId || !apiKey)) {
    throw new Error('Sandbox mode needs MANGOPAY_CLIENT_ID and MANGOPAY_API_KEY in .env');
  }
  const defaultUrl = mode === 'mock' ? 'http://127.0.0.1:4010' : 'https://api.sandbox.mangopay.com';
  return {
    mode,
    baseUrl: url(env, 'MANGOPAY_BASE_URL', defaultUrl),
    clientId: clientId ?? 'mock-client',
    apiKey: apiKey ?? 'mock-key',
    timeoutMs: int(env, 'PROVIDER_TIMEOUT_MS', 3000, 50, 60_000),
    maxAttempts: int(env, 'PROVIDER_MAX_ATTEMPTS', 3, 1, 10),
    backoffMs: int(env, 'PROVIDER_BACKOFF_MS', 100, 0, 10_000),
  };
}

// Kafka topic names allow [a-zA-Z0-9._-]; 40 characters leave room for the topic and its ".dlq" (max 249)
const TOPIC_PREFIX = /^[a-zA-Z0-9._-]{0,40}$/;

/** KAFKA_TOPIC_PREFIX: two runs sharing one broker (parallel lanes, see docs/parallel) never read each other's events. */
function topicPrefix(env: Env): string {
  const prefix = env['KAFKA_TOPIC_PREFIX'] ?? '';
  if (!TOPIC_PREFIX.test(prefix)) {
    throw new Error(`KAFKA_TOPIC_PREFIX must match ${TOPIC_PREFIX.source}, got "${prefix}"`);
  }
  return prefix;
}

function kafkaConfig(env: Env): KafkaConfig | undefined {
  const brokers = (env['KAFKA_BROKERS'] ?? '')
    .split(',')
    .map(b => b.trim())
    .filter(Boolean);
  if (brokers.length === 0) return undefined;
  return {
    brokers,
    topic: topicPrefix(env) + (env['KAFKA_TOPIC'] ?? 'payments.events'),
    publishTimeoutMs: int(env, 'KAFKA_PUBLISH_TIMEOUT_MS', 1500, 100, 30_000),
  };
}

export function loadConfig(env: Env = process.env): AppConfig {
  return {
    port: int(env, 'PORT', 3000, 1, 65_535),
    host: env['HOST'] ?? '127.0.0.1',
    logging: env['LOG'] !== 'off',
    testHooks: env['TEST_HOOKS'] === '1',
    provider: providerConfig(env),
    kafka: kafkaConfig(env),
  };
}
