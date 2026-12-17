import { Kafka, Producer, logLevel } from 'kafkajs';

// Where payments-api sends its events.
//  - KafkaPublisher    : real Kafka / Redpanda (KAFKA_BROKERS=host:port)
//  - InMemoryPublisher : no broker (default) - lets the webhook logic run and be tested anywhere
// Both are wrapped by RecordingPublisher so tests can see what was published (TEST_HOOKS=1 only).
export const TOPIC = process.env.KAFKA_TOPIC ?? 'payments.events';

export interface OutgoingEvent {
  topic: string;
  key: string;
  value: object;
}

export interface EventPublisher {
  readonly kind: 'kafka' | 'memory';
  publish(event: OutgoingEvent): Promise<void>;
  close(): Promise<void>;
}

export class InMemoryPublisher implements EventPublisher {
  readonly kind = 'memory' as const;
  async publish() {}
  async close() {}
}

export class KafkaPublisher implements EventPublisher {
  readonly kind = 'kafka' as const;
  private readonly producer: Producer;
  private connected?: Promise<void>;

  constructor(brokers: string[], private readonly timeoutMs: number) {
    const kafka = new Kafka({ clientId: 'payments-api', brokers, logLevel: logLevel.WARN });
    // idempotent producer: a retry inside the client cannot write the same message twice
    this.producer = kafka.producer({ idempotent: true, maxInFlightRequests: 1 });
  }

  async publish(event: OutgoingEvent) {
    this.connected ??= this.producer.connect();
    await this.connected;
    await this.producer.send({
      topic: event.topic,
      acks: -1,
      timeout: this.timeoutMs,
      messages: [{ key: event.key, value: JSON.stringify(event.value), headers: { 'content-type': 'application/json' } }],
    });
  }

  async close() {
    if (this.connected) await this.producer.disconnect();
  }
}

export class RecordingPublisher implements EventPublisher {
  readonly published: OutgoingEvent[] = [];
  /** test-only switch (TEST_HOOKS=1): simulates a broker that refuses every message */
  down = false;
  constructor(private readonly inner: EventPublisher) {}
  get kind() {
    return this.inner.kind;
  }
  async publish(event: OutgoingEvent) {
    if (this.down) throw new Error('event bus down (simulated)');
    await this.inner.publish(event);
    this.published.push(event);
  }
  close() {
    return this.inner.close();
  }
}

export function createPublisher(env = process.env): RecordingPublisher {
  const brokers = env.KAFKA_BROKERS?.split(',').map(b => b.trim()).filter(Boolean);
  const timeoutMs = Number(env.KAFKA_PUBLISH_TIMEOUT_MS ?? 1500);
  return new RecordingPublisher(brokers?.length ? new KafkaPublisher(brokers, timeoutMs) : new InMemoryPublisher());
}
