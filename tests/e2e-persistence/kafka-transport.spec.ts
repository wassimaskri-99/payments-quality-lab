import { toMessage } from '@payments-api/infrastructure/messaging/payment-event.message';
import { headersOf } from '@payments-api/infrastructure/messaging/payment-event.message';
import { KafkaTransport } from '@payments-api/infrastructure/messaging/publishers';
import { createTopic, isolatedPrefix, messagesOn } from '@support/kafka';
import { aContext, anEvent } from '@support/payment-events';
import { expect, test } from '@support/persistence-test';
import { TcpProxy } from '@support/tcp-proxy';

const BROKER = process.env.KAFKA_BROKERS!.split(',')[0]!;

test('a publication given up before it was sent (connection too slow) is never sent later, when Kafka answers again', async () => {
  const topic = `${isolatedPrefix()}payments.events`;
  await createTopic(BROKER, topic);
  const proxy = new TcpProxy(Number(BROKER.split(':')[1]));
  const brokers = [`127.0.0.1:${await proxy.start()}`];
  const transport = new KafkaTransport({ brokers, topic, publishTimeoutMs: 1000 });
  const event = anEvent();
  const record = { topic, key: event.resourceId, value: toMessage(event), headers: headersOf(aContext()) };

  proxy.hold();
  for (let i = 0; i < 3; i++) await expect(transport.send(record)).rejects.toThrow();
  proxy.release(); // what was held reaches Kafka: the abandoned producers get their answers
  await transport.send(record);
  await transport.close(); // waits for the abandoned producers
  expect(await messagesOn(BROKER, topic)).toBe(1);
  await proxy.stop();
});

test('several publications at once: all sent once; when Kafka hangs during the connection all are given up in time, and none is sent later', async () => {
  const topic = `${isolatedPrefix()}payments.events`;
  await createTopic(BROKER, topic);
  const transport = new KafkaTransport({ brokers: [BROKER], topic, publishTimeoutMs: 5000 });
  const records = Array.from({ length: 20 }, () => {
    const event = anEvent();
    return { topic, key: event.resourceId, value: toMessage(event), headers: headersOf(aContext()) };
  });
  await Promise.all(records.map(record => transport.send(record)));
  await transport.close();
  expect(await messagesOn(BROKER, topic)).toBe(20);

  const proxy = new TcpProxy(Number(BROKER.split(':')[1]));
  const slow = new KafkaTransport({ brokers: [`127.0.0.1:${await proxy.start()}`], topic, publishTimeoutMs: 1000 });
  proxy.hold();
  const started = performance.now();
  const outcomes = await Promise.allSettled(records.map(record => slow.send(record)));
  expect(outcomes.filter(o => o.status === 'rejected')).toHaveLength(20);
  expect(performance.now() - started).toBeLessThan(2000);
  proxy.release();
  await slow.send(records[0]!);
  await slow.close();
  expect(await messagesOn(BROKER, topic)).toBe(21);
  await proxy.stop();
});
