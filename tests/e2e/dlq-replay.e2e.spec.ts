import { execFile } from 'node:child_process';
import { test, expect } from '@playwright/test';
import { KafkaDeadLetterPublisher } from '@ledger-worker/infrastructure/kafka/kafka-dead-letter-publisher';
import { toMessage } from '@payments-api/infrastructure/messaging/payment-event.message';
import type { PayerId } from '@payments-api/domain/payer/value-objects';
import { KAFKA_BROKERS, newResourceId, WORKER } from '@support/events';
import { kafkaClient } from '@support/kafka';
import { aContext, anEvent, aPayin } from '@support/payment-events';
import { LANE, TOPIC } from '@support/ports';

// The real command, in its own process, on a real broker, with the ledger-worker of this run.
// Runs only when KAFKA_BROKERS is set (CI starts Redpanda; locally: docker compose --profile kafka up).
test.skip(!KAFKA_BROKERS, 'KAFKA_BROKERS not set: no broker to test against');

interface Line {
  readonly state: string;
  readonly partition: number;
  readonly offset: string;
  readonly requestId?: string;
  readonly eventId?: string;
}

/** `npm run dlq:replay -- ...args`, without npm: its exit code, and one object for each message it tells about. */
const dlqReplay = (...args: string[]) =>
  new Promise<{ exitCode: number; lines: Line[]; note: string }>(resolve => {
    const command = ['--import', 'tsx', 'services/ledger-worker/src/main/dlq-replay.ts', ...args];
    const env = { ...process.env, KAFKA_TOPIC_PREFIX: LANE.topicPrefix };
    const child = execFile(process.execPath, command, { env }, (_error, stdout, note) => {
      const lines = stdout.split('\n').filter(Boolean);
      resolve({ exitCode: child.exitCode ?? -1, lines: lines.map(line => JSON.parse(line) as Line), note });
    });
  });

/** A paid pay-in, as payments-api writes it on Kafka. */
function aCredit() {
  const { id: payinId, amount } = aPayin('usr_0123456789ab' as PayerId);
  return toMessage({ ...anEvent(newResourceId()), payin: { payinId, status: 'SUCCEEDED', amount: { ...amount } } });
}

/** Puts messages aside like the worker does; returns the request id of each one, to find them in the queue. */
async function putAside(...messages: { key: string; value: string }[]): Promise<string[]> {
  const producer = kafkaClient(KAFKA_BROKERS!.split(',')[0]!).producer();
  await producer.connect();
  const publisher = new KafkaDeadLetterPublisher(producer, TOPIC);
  const requestIds: string[] = [];
  for (const message of messages) {
    const { requestId } = aContext();
    await publisher.send({ ...message, partition: 0, offset: '0', requestId }, 'put aside by a test');
    requestIds.push(requestId);
  }
  await producer.disconnect();
  return requestIds;
}

const entriesOf = async (resourceId: string) =>
  (await (await fetch(`${WORKER}/entries?resourceId=${resourceId}`)).json()) as { eventId: string; amount?: object }[];
const duplicates = async () => ((await (await fetch(`${WORKER}/stats`)).json()) as { duplicates: number }).duplicates;

test.describe.configure({ mode: 'serial', timeout: 90_000 });

test.describe('dlq:replay on a real broker', () => {
  const position = ({ partition, offset }: Line) => `${partition}:${offset}`;

  test('listed, sent once, credited once; a pay-in credited already gets nothing more', async () => {
    const event = aCredit();
    const message = { key: event.resourceId, value: JSON.stringify(event) };
    const [first, again, poison] = await putAside(message, message, { key: newResourceId(), value: '{"cut' });

    const listed = await dlqReplay();
    expect(listed.exitCode).toBe(0);
    const line = (requestId: string | undefined) => listed.lines.find(l => l.requestId === requestId)!;
    expect(line(first)).toMatchObject({ state: 'ready', eventId: event.eventId });
    expect(line(poison)).toMatchObject({ state: 'left-aside', why: 'invalid JSON' });
    expect(await entriesOf(event.resourceId)).toEqual([]);

    expect((await dlqReplay('--send', '--message', position(line(first)))).exitCode).toBe(0);
    await expect
      .poll(async () => (await entriesOf(event.resourceId)).map(({ amount }) => amount), { timeout: 15_000 })
      .toEqual([{ value: 2500, currency: 'EUR' }]);

    const before = await duplicates();
    const secondCopy = await dlqReplay('--send', '--message', position(line(again)));
    expect(secondCopy.lines).toMatchObject([{ state: 'sent' }]);
    await expect.poll(duplicates, { timeout: 15_000 }).toBeGreaterThan(before);
    expect(await entriesOf(event.resourceId)).toHaveLength(1);

    // remembered by the broker: another process does not send it again
    const secondRun = await dlqReplay('--send', '--message', position(line(first)));
    expect(secondRun).toMatchObject({ exitCode: 0, lines: [{ state: 'already-replayed' }] });
  });

  test('--send --all ends by itself, tells what is left, and has nothing more to send after', async () => {
    const events = [aCredit(), aCredit()];
    const requestIds = await putAside(
      ...events.map(event => ({ key: event.resourceId, value: JSON.stringify(event) })),
      { key: newResourceId(), value: 'not json' },
    );
    const { exitCode, lines } = await dlqReplay('--send', '--all');
    expect(exitCode).toBe(3); // the unreadable one needs a person
    const stateOf = (requestId: string) => lines.find(l => l.requestId === requestId)?.state;
    expect(requestIds.map(stateOf)).toEqual(['sent', 'sent', 'left-aside']);
    for (const { resourceId } of events) {
      await expect.poll(() => entriesOf(resourceId), { timeout: 15_000 }).toHaveLength(1);
    }
    expect((await dlqReplay('--send', '--all')).lines.filter(({ state }) => state === 'sent')).toEqual([]);
  });

  test('no broker: exit code 1, the reason, nothing listed', async () => {
    const env = process.env.KAFKA_BROKERS;
    process.env.KAFKA_BROKERS = '127.0.0.1:1';
    try {
      expect(await dlqReplay()).toMatchObject({
        exitCode: 1,
        lines: [],
        note: expect.stringContaining('run it again'),
      });
    } finally {
      process.env.KAFKA_BROKERS = env;
    }
  });
});
