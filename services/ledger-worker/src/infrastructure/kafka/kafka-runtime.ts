import { Kafka, logLevel, type Consumer, type Producer } from 'kafkajs';
import type { IncomingMessage } from '../../application/ports/ports.js';

export interface KafkaRuntimeSettings {
  readonly brokers: readonly string[];
  readonly topic: string;
  readonly group: string;
}

/** Owns the Kafka connections of the worker: topics, consumer loop, DLQ producer. */
export class KafkaRuntime {
  private readonly kafka: Kafka;
  readonly producer: Producer;
  private readonly consumer: Consumer;

  constructor(private readonly settings: KafkaRuntimeSettings) {
    this.kafka = new Kafka({ clientId: 'ledger-worker', brokers: [...settings.brokers], logLevel: logLevel.WARN });
    this.producer = this.kafka.producer({ idempotent: true, maxInFlightRequests: 1 });
    this.consumer = this.kafka.consumer({ groupId: settings.group });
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
          requestId: message.headers?.['x-request-id']?.toString(),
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
