import { type Admin, Kafka, type Producer, logLevel } from 'kafkajs';
import type { RequestContext } from '../../application/dto/request-context.js';
import type { PaymentEventPublisher } from '../../application/ports/event-publisher.js';
import type { PaymentEvent } from '../../domain/payment-event/payment-event.js';
import { headersOf, type PaymentEventMessage, toMessage } from './payment-event.message.js';

export interface KafkaSettings {
  readonly brokers: readonly string[];
  readonly topic: string;
  readonly publishTimeoutMs: number;
}

export interface PublishedRecord {
  readonly topic: string;
  readonly key: string;
  readonly value: PaymentEventMessage;
  readonly headers: ReturnType<typeof headersOf>;
}

interface Transport {
  readonly kind: 'kafka' | 'memory';
  send(record: PublishedRecord): Promise<void>;
  /** true when a message sent now could be stored (readiness probe). */
  isReady(): Promise<boolean>;
  close(): Promise<void>;
}

/** The part of a kafkajs producer used here. */
export type ProducerClient = Pick<Producer, 'connect' | 'send' | 'disconnect'>;

interface ProducerConnection {
  readonly client: ProducerClient;
  readonly connected: Promise<void>;
  /** Ends with the last send asked so far; never rejects. One send at a time, so one given up can still be withdrawn. */
  lastSend: Promise<void>;
}

/** Rejects when `work` has not settled after `ms` (the timer is always cleared). */
function withDeadline<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`no answer within ${ms} ms`)), ms);
  });
  return Promise.race([work, deadline]).finally(() => clearTimeout(timer));
}

/**
 * Kafka transport: acks=all, key = resourceId (order per payment). One `send` = one request at most: the relay, or
 * Mangopay in memory mode, is the retry, so kafkajs must not retry too. A request given up while it is sent can still
 * arrive late (ADR 0008).
 */
export class KafkaTransport implements Transport {
  readonly kind = 'kafka' as const;
  private readonly kafka: Kafka;
  private producer: ProducerConnection | undefined;
  private readonly admin: Admin;
  private adminConnected: Promise<void> | undefined;
  /** Producers given up after a failure, until they are closed. */
  private readonly closing = new Set<Promise<void>>();

  constructor(
    private readonly settings: KafkaSettings,
    private readonly newProducer: () => ProducerClient = () => this.kafka.producer({ maxInFlightRequests: 1 }),
  ) {
    this.kafka = new Kafka({
      clientId: 'payments-api',
      brokers: [...settings.brokers],
      logLevel: logLevel.WARN,
      connectionTimeout: settings.publishTimeoutMs,
      requestTimeout: settings.publishTimeoutMs,
      retry: { retries: 0 }, // the relay, Mangopay and the readiness probe ask again themselves
    });
    this.admin = this.kafka.admin();
  }

  async send(record: PublishedRecord): Promise<void> {
    const connection = (this.producer ??= this.connectProducer());
    let givenUp = false;
    const previous = connection.lastSend;
    const sent = connection.connected
      .then(() => previous)
      .then(() => {
        if (givenUp) throw new Error('not sent in time'); // refused: must not leave later
        return connection.client.send({
          topic: record.topic,
          acks: -1,
          timeout: this.settings.publishTimeoutMs,
          messages: [{ key: record.key, value: JSON.stringify(record.value), headers: { ...record.headers } }],
        });
      });
    connection.lastSend = sent.then(
      () => undefined,
      () => undefined,
    );
    try {
      await withDeadline(sent, this.settings.publishTimeoutMs);
    } catch (error) {
      givenUp = true;
      this.giveUp(connection);
      throw error;
    }
  }

  /**
   * The state of this producer is unknown: the next message gets a new one, this one is closed once its last send has
   * ended. Several sends of one producer can fail together: the first one closes it.
   */
  private giveUp(connection: ProducerConnection): void {
    if (this.producer !== connection) return;
    this.producer = undefined;
    const closed: Promise<void> = connection.lastSend
      .then(() => connection.client.disconnect())
      .catch(() => undefined) // already closed
      .finally(() => this.closing.delete(closed));
    this.closing.add(closed);
  }

  private connectProducer(): ProducerConnection {
    const client = this.newProducer();
    return { client, connected: client.connect(), lastSend: Promise.resolve() };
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
    await Promise.all(this.closing);
    if (this.producer) await this.producer.client.disconnect();
    if (this.adminConnected) await this.admin.disconnect();
  }
}

/**
 * No broker: nothing leaves the process, events are dropped. For development and tests only (warning at start-up). With
 * PostgreSQL it is given events by the tests only: without a broker, the relay does not run (main/event-bus.ts).
 */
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

const MAX_RECORDED = 1000;

/** Adapter for the PaymentEventPublisher port. Keeps what it published (read by test hooks only). */
export class RecordingEventPublisher implements PaymentEventPublisher {
  readonly published: PublishedRecord[] = []; // the last MAX_RECORDED ones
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
      headers: headersOf(ctx),
    };
    await this.transport.send(record);
    this.published.push(record);
    if (this.published.length > MAX_RECORDED) this.published.shift();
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
