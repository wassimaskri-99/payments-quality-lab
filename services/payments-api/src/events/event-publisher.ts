import { Kafka, type Producer, logLevel } from 'kafkajs';
import type { KafkaConfig } from '../config.js';

// Where payments-api sends its events:
//  - KafkaPublisher    : real Kafka / Redpanda (KAFKA_BROKERS set)
//  - InMemoryPublisher : no broker (default), so the webhook logic runs and is testable anywhere
// RecordingPublisher wraps either one so tests can see what was published (TEST_HOOKS=1 only).
export interface OutgoingEvent {
  readonly topic: string;
  readonly key: string;
  readonly value: object;
}

export interface EventPublisher {
  readonly kind: 'kafka' | 'memory';
  publish(event: OutgoingEvent): Promise<void>;
  close(): Promise<void>;
}

export class InMemoryPublisher implements EventPublisher {
  readonly kind = 'memory' as const;
  publish(): Promise<void> {
    return Promise.resolve(); // nothing to send: the RecordingPublisher keeps the copy
  }
  close(): Promise<void> {
    return Promise.resolve();
  }
}

export class KafkaPublisher implements EventPublisher {
  readonly kind = 'kafka' as const;
  private readonly producer: Producer;
  private connected: Promise<void> | undefined;

  constructor(private readonly cfg: KafkaConfig) {
    const kafka = new Kafka({ clientId: 'payments-api', brokers: [...cfg.brokers], logLevel: logLevel.WARN });
    // idempotent producer: an internal retry of the client cannot write the same message twice
    this.producer = kafka.producer({ idempotent: true, maxInFlightRequests: 1 });
  }

  async publish(event: OutgoingEvent): Promise<void> {
    this.connected ??= this.producer.connect();
    await this.connected;
    await this.producer.send({
      topic: event.topic,
      acks: -1,
      timeout: this.cfg.publishTimeoutMs,
      messages: [
        { key: event.key, value: JSON.stringify(event.value), headers: { 'content-type': 'application/json' } },
      ],
    });
  }

  async close(): Promise<void> {
    if (this.connected) await this.producer.disconnect();
  }
}

export class RecordingPublisher implements EventPublisher {
  readonly published: OutgoingEvent[] = [];
  /** Test-only switch: simulates a broker that refuses every message. */
  down = false;

  constructor(private readonly inner: EventPublisher) {}

  get kind(): 'kafka' | 'memory' {
    return this.inner.kind;
  }

  async publish(event: OutgoingEvent): Promise<void> {
    if (this.down) throw new Error('event bus down (simulated)');
    await this.inner.publish(event);
    this.published.push(event);
  }

  close(): Promise<void> {
    return this.inner.close();
  }
}

export function createPublisher(kafka: KafkaConfig | undefined): RecordingPublisher {
  return new RecordingPublisher(kafka ? new KafkaPublisher(kafka) : new InMemoryPublisher());
}
