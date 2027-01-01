import { randomBytes } from 'node:crypto';
import { type Admin, Kafka, logLevel } from 'kafkajs';

/** A topic prefix of its own: no other API or worker reads or writes there. */
export const isolatedPrefix = () => `outbox${randomBytes(4).toString('hex')}.`;

export const kafkaClient = (broker: string) =>
  new Kafka({ clientId: 'tests', brokers: [broker], logLevel: logLevel.NOTHING });

async function withAdmin<T>(broker: string, work: (admin: Admin) => Promise<T>): Promise<T> {
  const admin = kafkaClient(broker).admin();
  await admin.connect();
  try {
    return await work(admin);
  } finally {
    await admin.disconnect();
  }
}

export const createTopic = (broker: string, topic: string) =>
  withAdmin(broker, admin => admin.createTopics({ waitForLeaders: true, topics: [{ topic, numPartitions: 3 }] }));

/** Messages really written on a topic, duplicates included (which the ledger would hide). */
export const messagesOn = (broker: string, topic: string): Promise<number> =>
  withAdmin(broker, async admin =>
    (await admin.fetchTopicOffsets(topic)).reduce((total, { high }) => total + Number(high), 0),
  );
