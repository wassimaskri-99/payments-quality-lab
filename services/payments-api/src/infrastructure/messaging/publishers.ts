import { type Admin, Kafka, type Producer, logLevel } from 'kafkajs';
import type { RequestContext } from '../../application/dto/request-context.js';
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
  /** Kafka headers: content-type and x-request-id (correlation, docs/adr/0007-correlation-id.md). */
  readonly headers: Readonly<Record<string, string>>;
}

interface Transport {
  readonly kind: 'kafka' | 'memory';
  send(record: PublishedRecord): Promise<void>;
  /** true when a message sent now could be stored (readiness probe). */
  isReady(): Promise<boolean>;
  close(): Promise<void>;
}

/** Rejects when `work` has not settled after `ms` (the timer is always cleared). */
function withDeadline<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`no answer within ${ms} ms`)), ms);
  });
  return Promise.race([work, deadline]).finally(() => clearTimeout(timer));
}

/** Kafka transport: idempotent producer, acks=all, key = resourceId (order per payment). */
export class KafkaTransport implements Transport {
  readonly kind = 'kafka' as const;
  private readonly producer: Producer;
  private readonly admin: Admin;
  private connected: Promise<void> | undefined;
  private adminConnected: Promise<void> | undefined;

  constructor(private readonly settings: KafkaSettings) {
    const kafka = new Kafka({ clientId: 'payments-api', brokers: [...settings.brokers], logLevel: logLevel.WARN });
    this.producer = kafka.producer({ idempotent: true, maxInFlightRequests: 1 });
    // readiness asks once and answers fast: no retry loop behind a probe
    this.admin = kafka.admin({ retry: { retries: 0 } });
  }

  async send(record: PublishedRecord): Promise<void> {
    this.connected ??= this.producer.connect();
    await this.connected;
    await this.producer.send({
      topic: record.topic,
      acks: -1,
      timeout: this.settings.publishTimeoutMs,
      messages: [{ key: record.key, value: JSON.stringify(record.value), headers: { ...record.headers } }],
    });
  }

  /** Ready = the cluster answers a metadata request within publishTimeoutMs. */
  async isReady(): Promise<boolean> {
    try {
      this.adminConnected ??= this.admin.connect();
      await withDeadline(
        this.adminConnected.then(() => this.admin.describeCluster()),
        this.settings.publishTimeoutMs,
      );
      return true;
    } catch {
      // not an error to report here: "not ready" is the answer (kafkajs logs the cause), next probe reconnects
      this.adminConnected = undefined;
      return false;
    }
  }

  async close(): Promise<void> {
    if (this.connected) await this.producer.disconnect();
    if (this.adminConnected) await this.admin.disconnect();
  }
}

/** No broker: nothing leaves the process (the recording publisher keeps a copy for tests). */
export class NoopTransport implements Transport {
  readonly kind = 'memory' as const;
  send(): Promise<void> {
    return Promise.resolve();
  }
  isReady(): Promise<boolean> {
    return Promise.resolve(true);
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

  async publish(event: PaymentEvent, ctx: RequestContext): Promise<void> {
    if (this.down) throw new Error('event bus down (simulated)');
    const record: PublishedRecord = {
      topic: this.topic,
      key: event.resourceId,
      value: toMessage(event),
      headers: { 'content-type': 'application/json', 'x-request-id': ctx.requestId },
    };
    await this.transport.send(record);
    this.published.push(record);
  }

  async isReady(): Promise<boolean> {
    return !this.down && (await this.transport.isReady());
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
