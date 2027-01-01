import { test, expect } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { Kafka, logLevel } from 'kafkajs';
import { KAFKA_BROKERS, WORKER, eventSchemaErrors, hookUrl, newResourceId } from '@support/events';
import { newPayin } from '@support/payins';
import { payinIs } from '@support/wiremock';
import { TOPIC } from '@support/ports';

// End to end with a real broker: webhook -> payments-api -> Kafka -> ledger-worker.
// Runs only when KAFKA_BROKERS is set (CI starts Redpanda; locally: docker compose --profile kafka up).
test.skip(!KAFKA_BROKERS, 'KAFKA_BROKERS not set: no broker to test against');

const DLQ = `${TOPIC}.dlq`;
const DATE = 1765980000;
const kafka = () =>
  new Kafka({ clientId: 'e2e-tests', brokers: KAFKA_BROKERS!.split(','), logLevel: logLevel.NOTHING });

/** Reads a topic from the beginning with a throw-away group and returns the messages matching `keep`. */
async function readTopic(topic: string, keep: (key: string) => boolean, expected: number, timeoutMs = 15_000) {
  const consumer = kafka().consumer({ groupId: `e2e-${Date.now()}-${Math.random()}` });
  const found: { key: string; value: string; headers: Record<string, string>; partition: number }[] = [];
  await consumer.connect();
  await consumer.subscribe({ topic, fromBeginning: true });
  await new Promise<void>(resolve => {
    const timer = setTimeout(resolve, timeoutMs);
    void consumer.run({
      eachMessage: async ({ message, partition }) => {
        const key = message.key?.toString() ?? '';
        if (!keep(key)) return;
        const headers = Object.fromEntries(
          Object.entries(message.headers ?? {}).map(([k, v]) => [k, v?.toString() ?? '']),
        );
        found.push({ key, value: message.value?.toString() ?? '', headers, partition });
        if (found.length >= expected) {
          clearTimeout(timer);
          resolve();
        }
      },
    });
  });
  await consumer.disconnect();
  return found;
}

const ledger = async (resourceId: string) =>
  (await fetch(`${WORKER}/entries?resourceId=${resourceId}`)).json() as Promise<
    { type: string; partition: number; amount?: object }[]
  >;

test.describe.configure({ mode: 'serial' });

test.describe('Kafka end to end (Redpanda)', () => {
  test('webhook -> one message on payments.events, key = resourceId, value matches the schema', async ({ request }) => {
    const rid = newResourceId();
    expect(
      (await request.get(hookUrl({ EventType: 'PAYIN_NORMAL_SUCCEEDED', RessourceId: rid, Date: DATE }))).status(),
    ).toBe(200);

    const messages = await readTopic(TOPIC, k => k === rid, 1);
    expect(messages).toHaveLength(1);
    const [message] = messages;
    expect(eventSchemaErrors(JSON.parse(message!.value))).toEqual([]);
    expect(message!.headers['content-type']).toBe('application/json');
  });

  test('the Kafka message carries the X-Request-Id of the webhook call in its x-request-id header', async ({
    request,
  }) => {
    const id = randomUUID();
    const rid = newResourceId();
    const url = hookUrl({ EventType: 'PAYIN_NORMAL_SUCCEEDED', RessourceId: rid, Date: DATE });
    expect((await request.get(url, { headers: { 'X-Request-Id': id } })).status()).toBe(200);
    const [message] = await readTopic(TOPIC, k => k === rid, 1);
    expect(message!.headers['x-request-id']).toBe(id);
  });

  test('ledger-worker records the payment once, even when Mangopay sends it twice', async ({ request }) => {
    const rid = newResourceId();
    const url = hookUrl({ EventType: 'PAYIN_NORMAL_SUCCEEDED', RessourceId: rid, Date: DATE });
    await request.get(url);
    await request.get(url);
    await expect.poll(() => ledger(rid), { timeout: 15_000 }).toHaveLength(1);
  });

  test('the same event written twice on Kafka (producer replay) is recorded once by the worker', async () => {
    const rid = newResourceId();
    const event = {
      eventId: 'evt_' + 'a'.repeat(8) + rid.slice(-16),
      type: 'PAYIN_NORMAL_SUCCEEDED',
      resourceId: rid,
      occurredAt: '2025-12-17T14:00:00.000Z',
      receivedAt: '2025-12-17T14:00:01.000Z',
      source: 'mangopay-webhook',
    };
    const producer = kafka().producer();
    await producer.connect();
    const before = await (await fetch(`${WORKER}/stats`)).json();
    await producer.send({
      topic: TOPIC,
      messages: [
        { key: rid, value: JSON.stringify(event) },
        { key: rid, value: JSON.stringify(event) },
      ],
    });
    await producer.disconnect();

    await expect.poll(() => ledger(rid), { timeout: 15_000 }).toHaveLength(1);
    await expect
      .poll(async () => (await (await fetch(`${WORKER}/stats`)).json()).duplicates, { timeout: 15_000 })
      .toBeGreaterThan(before.duplicates);
  });

  test('a paid pay-in is credited once in the ledger, with the amount of our request', async ({ request }) => {
    const { payin } = await newPayin(request);
    await payinIs(payin, { Status: 'SUCCEEDED' });
    for (const date of [DATE, DATE, DATE + 1]) {
      const url = hookUrl({ EventType: 'PAYIN_NORMAL_SUCCEEDED', RessourceId: payin.providerPayinId, Date: date });
      expect((await request.get(url)).status()).toBe(200);
    }
    const amounts = async () => (await ledger(payin.providerPayinId)).map(e => e.amount);
    await expect.poll(amounts, { timeout: 15_000 }).toEqual([payin.amount, undefined]);
  });

  test('a poison message goes to the DLQ with the reason, and the worker keeps processing', async ({ request }) => {
    const poisonKey = newResourceId('poison_');
    const requestId = randomUUID();
    const producer = kafka().producer();
    await producer.connect();
    await producer.send({
      topic: TOPIC,
      messages: [{ key: poisonKey, value: '{"not": "an event"', headers: { 'x-request-id': requestId } }],
    });
    await producer.disconnect();

    const dead = await readTopic(DLQ, k => k === poisonKey, 1);
    expect(dead).toHaveLength(1);
    const [deadLetter] = dead;
    expect(deadLetter!.headers['error']).toContain('invalid JSON');
    expect(deadLetter!.headers['original-topic']).toBe(TOPIC);
    expect(deadLetter!.headers['x-request-id']).toBe(requestId);

    // the worker is not stuck behind the poison message
    const rid = newResourceId();
    await request.get(hookUrl({ EventType: 'PAYIN_NORMAL_SUCCEEDED', RessourceId: rid, Date: DATE }));
    await expect.poll(() => ledger(rid), { timeout: 15_000 }).toHaveLength(1);
  });

  test('events of one payment are processed in the order Mangopay sent them (same key = same partition)', async ({
    request,
  }) => {
    const rid = newResourceId();
    const types = ['PAYIN_NORMAL_CREATED', 'PAYIN_NORMAL_SUCCEEDED', 'PAYIN_REFUND_SUCCEEDED'];
    for (const [i, type] of types.entries()) {
      expect((await request.get(hookUrl({ EventType: type, RessourceId: rid, Date: DATE + i }))).status()).toBe(200);
    }
    await expect.poll(async () => (await ledger(rid)).map(e => e.type), { timeout: 15_000 }).toEqual(types);
    const partitions = new Set((await ledger(rid)).map(e => e.partition));
    expect(partitions.size).toBe(1);
  });
});
