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
