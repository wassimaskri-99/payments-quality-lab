import { Kafka, logLevel, type Consumer, type Producer } from 'kafkajs';
import type { IncomingMessage } from '../../application/ports/ports.js';
import { headerOf, HEADERS, replaysIn } from './dead-letter-headers.js';

export interface KafkaRuntimeSettings {
  readonly brokers: readonly string[];
  readonly topic: string;
  readonly group: string;
}

/** The part of kafkajs used here. */
export type KafkaClients = Pick<Kafka, 'admin' | 'producer' | 'consumer'>;

export const connectTo = (brokers: readonly string[]): KafkaClients =>
  new Kafka({ clientId: 'ledger-worker', brokers: [...brokers], logLevel: logLevel.WARN });

/** Owns the Kafka connections of the worker: topics, consumer loop, DLQ producer. */
export class KafkaRuntime {
  readonly producer: Producer;
  private readonly consumer: Consumer;

  /**
   * `onConsumerStopped`: nothing is read any more, and kafkajs will not try again. It restarts the consumer by itself after a
   * temporary error only: not after a right withdrawn on the topic, or a defect in `onMessage`.
   */
  constructor(
    private readonly settings: KafkaRuntimeSettings,
    onConsumerStopped: (error: Error) => void,
    private readonly kafka: KafkaClients = connectTo(settings.brokers),
  ) {
    this.producer = this.kafka.producer({ idempotent: true, maxInFlightRequests: 1 });
    this.consumer = this.kafka.consumer({ groupId: settings.group });
    this.consumer.on(this.consumer.events.CRASH, ({ payload: { error, restart } }) => {
      if (!restart) onConsumerStopped(error);
    });
  }

  async start(onMessage: (m: IncomingMessage) => Promise<unknown>): Promise<void> {
    await this.ensureTopics();
    await this.producer.connect();
    await this.consumer.connect();
    await this.consumer.subscribe({ topic: this.settings.topic, fromBeginning: true });
    await this.consumer.run({
      eachMessage: async ({ partition, message }) => {
        await onMessage({
          key: message.key?.toString(),
          value: message.value?.toString(),
          partition,
          offset: message.offset,
          requestId: headerOf(message.headers, HEADERS.requestId),
          replays: replaysIn(message.headers),
        });
      },
    });
  }

  async stop(): Promise<void> {
    await Promise.allSettled([this.consumer.disconnect(), this.producer.disconnect()]);
  }

  private async ensureTopics(): Promise<void> {
    const admin = this.kafka.admin();
    await admin.connect();
    await admin.createTopics({
      waitForLeaders: true,
      topics: [
        { topic: this.settings.topic, numPartitions: 3 },
        { topic: `${this.settings.topic}.dlq`, numPartitions: 1 },
      ],
    });
    await admin.disconnect();
  }
}
