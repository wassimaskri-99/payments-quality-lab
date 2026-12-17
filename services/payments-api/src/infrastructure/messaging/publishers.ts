import { Kafka, type Producer, logLevel } from 'kafkajs';
import type { PaymentEventPublisher } from '../../application/ports/event-publisher.js';
import type { PaymentEvent } from '../../domain/payment-event/payment-event.js';
import { type PaymentEventMessage, toMessage } from './payment-event.message.js';

export interface KafkaSettings {
  readonly brokers: readonly string[];
  readonly topic: string;
  readonly publishTimeoutMs: number;
}

export interface PublishedRecord {
  readonly topic: string;
  readonly key: string;
  readonly value: PaymentEventMessage;
}

interface Transport {
  readonly kind: 'kafka' | 'memory';
  send(record: PublishedRecord): Promise<void>;
  close(): Promise<void>;
}

/** Kafka transport: idempotent producer, acks=all, key = resourceId (order per payment). */
export class KafkaTransport implements Transport {
  readonly kind = 'kafka' as const;
  private readonly producer: Producer;
  private connected: Promise<void> | undefined;

  constructor(private readonly settings: KafkaSettings) {
    const kafka = new Kafka({ clientId: 'payments-api', brokers: [...settings.brokers], logLevel: logLevel.WARN });
    this.producer = kafka.producer({ idempotent: true, maxInFlightRequests: 1 });
  }

  async send(record: PublishedRecord): Promise<void> {
    this.connected ??= this.producer.connect();
    await this.connected;
    await this.producer.send({
      topic: record.topic,
      acks: -1,
      timeout: this.settings.publishTimeoutMs,
      messages: [
        { key: record.key, value: JSON.stringify(record.value), headers: { 'content-type': 'application/json' } },
      ],
    });
  }

  async close(): Promise<void> {
    if (this.connected) await this.producer.disconnect();
  }
}

/** No broker: nothing leaves the process (the recording publisher keeps a copy for tests). */
export class NoopTransport implements Transport {
  readonly kind = 'memory' as const;
  send(): Promise<void> {
    return Promise.resolve();
  }
  close(): Promise<void> {
    return Promise.resolve();
  }
}

/** Adapter for the PaymentEventPublisher port. Keeps what it published (read by test hooks only). */
export class RecordingEventPublisher implements PaymentEventPublisher {
  readonly published: PublishedRecord[] = [];
  /** Test-only switch: simulates a broker that refuses every message. */
  down = false;

  constructor(
    private readonly transport: Transport,
    private readonly topic: string,
  ) {}

  get kind(): 'kafka' | 'memory' {
    return this.transport.kind;
  }

  async publish(event: PaymentEvent): Promise<void> {
    if (this.down) throw new Error('event bus down (simulated)');
    const record: PublishedRecord = { topic: this.topic, key: event.resourceId, value: toMessage(event) };
    await this.transport.send(record);
    this.published.push(record);
  }

  close(): Promise<void> {
    return this.transport.close();
  }
}

export function createEventPublisher(kafka: KafkaSettings | undefined): RecordingEventPublisher {
  return kafka
    ? new RecordingEventPublisher(new KafkaTransport(kafka), kafka.topic)
    : new RecordingEventPublisher(new NoopTransport(), 'payments.events');
}
