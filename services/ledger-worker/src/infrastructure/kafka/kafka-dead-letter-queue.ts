import { randomUUID } from 'node:crypto';
import type { Consumer, KafkaMessage, Producer } from 'kafkajs';
import type { DeadLetter, DeadLetterQueue } from '../../application/ports/dead-letters.js';
import { headerOf, HEADERS, replaysIn } from './dead-letter-headers.js';
import { connectTo, type KafkaClients, type KafkaRuntimeSettings } from './kafka-runtime.js';

/** Longer than Kafka takes to give a partition to a new consumer. */
const SILENCE_MS = 30_000;

interface ReadMessage {
  readonly partition: number;
  readonly message: Pick<KafkaMessage, 'offset' | 'key' | 'value' | 'headers'>;
}

const positionOf = (partition: number, offset: string) => `${partition}:${offset}`;

/**
 * <topic>.dlq, read from its beginning at each run: its size is bounded by the retention of the topic. What was replayed is
 * written there too, as a mark that follows the message in its partition: it cannot be deleted before the message is.
 */
export class KafkaDeadLetterQueue implements DeadLetterQueue {
  readonly sourceTopic: string;
  private readonly topic: string;
  private readonly kafka: KafkaClients;
  private readonly silenceMs: number;
  private producer: Producer | undefined;

  constructor(
    private readonly settings: KafkaRuntimeSettings,
    { kafka, silenceMs }: { readonly kafka?: KafkaClients; readonly silenceMs?: number } = {},
  ) {
    this.sourceTopic = settings.topic;
    this.topic = `${settings.topic}.dlq`;
    this.kafka = kafka ?? connectTo(settings.brokers);
    this.silenceMs = silenceMs ?? SILENCE_MS;
  }

  async read(): Promise<readonly DeadLetter[]> {
    const read = await this.readAll(await this.lastOffsets());
    const replayed = new Set(
      read.flatMap(({ partition, message: { headers } }) => {
        const offset = headerOf(headers, HEADERS.replayedOffset);
        return offset === undefined ? [] : [positionOf(partition, offset)];
      }),
    );
    return read
      .filter(({ message: { headers } }) => headerOf(headers, HEADERS.replayedOffset) === undefined)
      .map(({ partition, message: { offset, key, value, headers } }) => ({
        partition,
        offset,
        key: key?.toString(),
        value: value?.toString(),
        reason: headerOf(headers, HEADERS.error) ?? 'unknown',
        sourceTopic: headerOf(headers, HEADERS.sourceTopic),
        requestId: headerOf(headers, HEADERS.requestId),
        replays: replaysIn(headers),
        replayed: replayed.has(positionOf(partition, offset)),
      }));
  }

  async republish({ key, value, requestId, replays }: DeadLetter): Promise<void> {
    const headers = {
      ...(requestId === undefined ? {} : { [HEADERS.requestId]: requestId }),
      [HEADERS.replays]: String(replays + 1),
    };
    const producer = await this.connectedProducer();
    await producer.send({ topic: this.sourceTopic, messages: [{ key: key ?? null, value: value ?? null, headers }] });
  }

  async markReplayed({ partition, offset }: DeadLetter): Promise<void> {
    const mark = { partition, key: null, value: null, headers: { [HEADERS.replayedOffset]: offset } };
    const producer = await this.connectedProducer();
    await producer.send({ topic: this.topic, messages: [mark] });
  }

  async close(): Promise<void> {
    await this.producer?.disconnect();
  }

  private async connectedProducer(): Promise<Producer> {
    if (this.producer) return this.producer;
    const producer = this.kafka.producer({ idempotent: true, maxInFlightRequests: 1 });
    await producer.connect();
    this.producer = producer;
    return producer;
  }

  /** The last offset of each partition that has messages: where this reading ends, whatever is written meanwhile. */
  private async lastOffsets(): Promise<Map<number, bigint>> {
    const admin = this.kafka.admin();
    await admin.connect();
    try {
      const offsets = await admin.fetchTopicOffsets(this.topic);
      return new Map(
        offsets
          .filter(({ high, low }) => BigInt(high) > BigInt(low))
          .map(({ partition, high }) => [partition, BigInt(high) - 1n]),
      );
    } finally {
      await admin.disconnect();
    }
  }

  private async readAll(last: Map<number, bigint>): Promise<readonly ReadMessage[]> {
    if (last.size === 0) return [];
    // a group of its own at each run: nobody to wait for after a crash, and it commits nothing, so Kafka forgets it
    const consumer = this.kafka.consumer({ groupId: `${this.settings.group}.dlq-replay.${randomUUID()}` });
    try {
      await consumer.connect();
      await consumer.subscribe({ topic: this.topic, fromBeginning: true });
      return await this.readUntil(last, consumer);
    } finally {
      await consumer.disconnect();
    }
  }

  private readUntil(last: Map<number, bigint>, consumer: Consumer): Promise<readonly ReadMessage[]> {
    const read = new Map<string, ReadMessage>(); // by position: Kafka may give a message twice
    const unfinished = new Set(last.keys());
    return new Promise((resolve, reject) => {
      const giveUp = () => reject(new Error(`${this.topic} not read to its end: nothing for ${this.silenceMs} ms`));
      const silence = setTimeout(giveUp, this.silenceMs);
      const eachMessage = ({ partition, message }: ReadMessage): Promise<void> => {
        silence.refresh();
        const end = last.get(partition) ?? -1n;
        const offset = BigInt(message.offset);
        if (offset <= end) read.set(positionOf(partition, message.offset), { partition, message });
        if (offset >= end) unfinished.delete(partition);
        if (unfinished.size === 0) {
          clearTimeout(silence);
          resolve([...read.values()]);
        }
        return Promise.resolve();
      };
      consumer.run({ autoCommit: false, eachMessage }).catch(reject);
    });
  }
}
