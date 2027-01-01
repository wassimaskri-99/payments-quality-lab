import type { KafkaClients } from '@ledger-worker/infrastructure/kafka/kafka-runtime';
import type { IHeaders } from 'kafkajs';

interface Sent {
  readonly key?: string | null;
  readonly value: string | null;
  readonly headers?: IHeaders;
  readonly partition?: number;
}
export interface StoredMessage {
  readonly offset: string;
  readonly key: Buffer | null;
  readonly value: Buffer | null;
  readonly headers: Readonly<Record<string, Buffer>>;
}
type OnMessage = (payload: { topic: string; partition: number; message: StoredMessage }) => Promise<void>;
interface Reader {
  topic: string;
  onMessage: OnMessage | undefined;
  readonly next: number[];
}

const PARTITIONS = 3;
const bytes = (text: string | null | undefined) => (text === null || text === undefined ? null : Buffer.from(text));

/**
 * A broker in memory, behind the part of kafkajs that ledger-worker uses: topics that keep everything, and consumers that
 * read them from the beginning. What Kafka itself does (groups, acknowledgements, retries) is for tests/e2e.
 */
export class FakeKafka {
  private readonly topics = new Map<string, StoredMessage[][]>();
  private readonly readers = new Set<Reader>();
  private reading: Promise<void> = Promise.resolve();
  /** Called before each message is stored: throws to refuse it. */
  onSend: (topic: string, message: Sent) => void = () => undefined;
  /** Offsets that are announced, and never given to a consumer. */
  silent = false;

  /** "partition:offset" of the last message stored. */
  lastStored = '';

  readonly clients = {
    admin: () => this.admin(),
    producer: () => this.producer(),
    consumer: () => this.consumer(),
  } as unknown as KafkaClients;

  /** Every message of a topic, partition after partition. */
  on(topic: string): readonly StoredMessage[] {
    return this.partitionsOf(topic).flat();
  }

  store(topic: string, message: Sent): void {
    this.onSend(topic, message);
    const partitions = this.partitionsOf(topic);
    const partition =
      message.partition ?? [...(message.key ?? '')].reduce((n, c) => n + c.charCodeAt(0), 0) % PARTITIONS;
    const headers = Object.entries(message.headers ?? {}).map(([name, value]) => [name, Buffer.from(String(value))]);
    const offset = String(partitions[partition]!.length);
    this.lastStored = `${partition}:${offset}`;
    partitions[partition]!.push({
      offset,
      key: bytes(message.key),
      value: bytes(message.value),
      headers: Object.fromEntries(headers) as Record<string, Buffer>,
    });
  }

  /** Resolves once every consumer has read everything, what they wrote meanwhile included. */
  allRead(): Promise<void> {
    this.reading = this.reading.then(() => this.giveEverything());
    return this.reading;
  }

  private partitionsOf(topic: string): StoredMessage[][] {
    const known = this.topics.get(topic) ?? Array.from({ length: PARTITIONS }, () => []);
    this.topics.set(topic, known);
    return known;
  }

  private async giveEverything(): Promise<void> {
    for (let given = true; given;) {
      given = false;
      for (const reader of this.readers) given = (await this.giveNext(reader)) || given;
    }
  }

  private async giveNext(reader: Reader): Promise<boolean> {
    if (this.silent || !reader.onMessage) return false;
    for (const [partition, messages] of this.partitionsOf(reader.topic).entries()) {
      const message = messages[reader.next[partition]!];
      if (!message) continue;
      await reader.onMessage({ topic: reader.topic, partition, message });
      reader.next[partition]!++;
      return true;
    }
    return false;
  }

  private admin() {
    return {
      connect: () => Promise.resolve(),
      disconnect: () => Promise.resolve(),
      createTopics: () => Promise.resolve(true),
      fetchTopicOffsets: (topic: string) =>
        Promise.resolve(
          this.partitionsOf(topic).map(({ length }, partition) => {
            const high = String(length);
            return { partition, offset: high, high, low: '0' };
          }),
        ),
    };
  }

  private producer() {
    return {
      connect: () => Promise.resolve(),
      disconnect: () => Promise.resolve(),
      send: async ({ topic, messages }: { topic: string; messages: Sent[] }) => {
        await Promise.resolve();
        for (const message of messages) this.store(topic, message);
      },
    };
  }

  private consumer() {
    const reader: Reader = { topic: '', onMessage: undefined, next: Array.from({ length: PARTITIONS }, () => 0) };
    return {
      events: { CRASH: 'consumer.crash' },
      on: () => undefined,
      connect: () => Promise.resolve(),
      disconnect: () => Promise.resolve(void this.readers.delete(reader)),
      subscribe: ({ topic }: { topic: string }) => Promise.resolve(void (reader.topic = topic)),
      run: ({ eachMessage }: { eachMessage: OnMessage }) => {
        reader.onMessage = eachMessage;
        this.readers.add(reader);
        void this.allRead();
        return Promise.resolve();
      },
    };
  }
}
