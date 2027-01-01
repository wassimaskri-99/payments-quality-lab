import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';
import type { LedgerRepository } from '@ledger-worker/application/ports/ledger-repository';
import { EventRefused } from '@ledger-worker/application/ports/ledger-repository';
import { ProcessPaymentEvent } from '@ledger-worker/application/use-cases/process-payment-event';
import { ReplayDeadLetters, ReviewDeadLetters } from '@ledger-worker/application/use-cases/replay-dead-letters';
import { AjvEventValidator } from '@ledger-worker/infrastructure/ajv-event-validator';
import { KafkaDeadLetterPublisher } from '@ledger-worker/infrastructure/kafka/kafka-dead-letter-publisher';
import { KafkaDeadLetterQueue } from '@ledger-worker/infrastructure/kafka/kafka-dead-letter-queue';
import { KafkaRuntime } from '@ledger-worker/infrastructure/kafka/kafka-runtime';
import { clock, RecordingMetrics } from './fakes';
import { InMemoryLedgerRepository } from '@ledger-worker/infrastructure/persistence/in-memory-ledger-repository';
import { runDlqReplay } from '@ledger-worker/interface/cli/dlq-replay.command';
import { newResourceId } from '@support/events';
import { FakeKafka } from '@support/fake-kafka';
import { aContext, anEvent, aPayin } from '@support/payment-events';
import { toMessage } from '@payments-api/infrastructure/messaging/payment-event.message';
import type { PayerId } from '@payments-api/domain/payer/value-objects';

// The command `npm run dlq:replay` and the worker, on a broker in memory. On a real one: tests/e2e/dlq-replay.e2e.spec.ts.
const TOPIC = 'payments.events';
const DLQ = `${TOPIC}.dlq`;
const settings = { brokers: ['127.0.0.1:1'], topic: TOPIC, group: 'ledger-worker' };
const validator = new AjvEventValidator(
  JSON.parse(readFileSync('contracts/events/payment-event.schema.json', 'utf8')) as object,
);

/** A paid pay-in, as payments-api writes it on Kafka. */
function aCredit(resourceId = newResourceId()) {
  const { id: payinId, amount } = aPayin('usr_0123456789ab' as PayerId);
  const event = { ...anEvent(resourceId), type: 'PAYIN_NORMAL_SUCCEEDED' };
  return toMessage({ ...event, payin: { payinId, status: 'SUCCEEDED', amount: { ...amount } } });
}

function setup() {
  const kafka = new FakeKafka();
  /** Puts a message aside like the worker does. */
  const reject = async (value: string, { key = keyOf(value), reason = 'schema of yesterday' } = {}) => {
    const requestId = aContext().requestId;
    const publisher = new KafkaDeadLetterPublisher(kafka.clients.producer(), TOPIC);
    await publisher.send({ key, value, partition: 2, offset: '40', requestId }, reason);
    return { requestId, position: kafka.lastStored };
  };
  const run = async (...args: string[]) => {
    const lines: Record<string, unknown>[] = [];
    const notes: string[] = [];
    const queue = new KafkaDeadLetterQueue(settings, { kafka: kafka.clients, silenceMs: 200 });
    const exitCode = await runDlqReplay(args, {
      review: new ReviewDeadLetters(queue, validator),
      replay: new ReplayDeadLetters(queue, validator),
      print: line => lines.push(JSON.parse(line) as Record<string, unknown>),
      note: text => notes.push(text),
    });
    await queue.close();
    return { exitCode, lines, note: notes.join('\n') };
  };
  const startWorker = async (ledger: LedgerRepository) => {
    const runtime = new KafkaRuntime(settings, () => undefined, kafka.clients);
    const deadLetters = new KafkaDeadLetterPublisher(runtime.producer, TOPIC);
    const useCase = new ProcessPaymentEvent({ ledger, validator, deadLetters, metrics: new RecordingMetrics(), clock });
    await runtime.start(message => useCase.execute(message));
    await kafka.allRead();
    return useCase;
  };
  return { kafka, reject, run, startWorker };
}

function keyOf(value: string): string | undefined {
  try {
    return (JSON.parse(value) as { resourceId?: string }).resourceId;
  } catch {
    return 'payin_m_unreadable';
  }
}

test.describe('npm run dlq:replay, without --send', () => {
  test('lists what is there and why, sends nothing', async () => {
    const { kafka, reject, run } = setup();
    const event = aCredit();
    const { requestId, position } = await reject(JSON.stringify(event));
    const { exitCode, lines, note } = await run();
    expect(exitCode).toBe(0);
    const [partition, offset] = position.split(':');
    const { eventId, type } = event;
    const known = { eventId, type, requestId, replays: 0 };
    expect(lines).toEqual([
      { state: 'ready', partition: Number(partition), offset, rejected: 'schema of yesterday', ...known },
    ]);
    expect(note).toContain('nothing sent');
    expect(kafka.on(TOPIC)).toEqual([]);
    expect(kafka.on(DLQ)).toHaveLength(1);
  });

  test('says which messages would only be rejected again', async () => {
    const { kafka, reject, run } = setup();
    const event = aCredit();
    await reject('{"not": "json"');
    await reject(JSON.stringify({ ...event, unknownBlock: {} }));
    await reject(JSON.stringify(event), { key: 'another_key' });
    kafka.store(DLQ, { key: event.resourceId, value: JSON.stringify(event) }); // not written by the worker
    const { exitCode, lines } = await run();
    expect(exitCode).toBe(0);
    expect(lines.map(({ state }) => state)).toEqual(Array(4).fill('left-aside'));
    expect(lines.map(({ why }) => why).sort()).toEqual([
      'data must NOT have additional properties',
      'invalid JSON',
      'message key must equal resourceId',
      `not rejected from ${TOPIC}`,
    ]);
  });

  test('never shows the content of a message, even in the place of an id', async () => {
    const { reject, run } = setup();
    const [email, name] = ['ada@example.com', 'Lovelace'];
    await reject(JSON.stringify({ ...aCredit(email), eventId: email, type: name, lastName: name }));
    await reject(JSON.stringify(aCredit(email)));
    const { lines, note } = await run();
    expect(lines).toHaveLength(2);
    const output = JSON.stringify(lines) + note;
    for (const content of [email, name, 'amount']) expect(output).not.toContain(content);
  });

  test('an empty queue is not an error', async () => {
    expect(await setup().run()).toMatchObject({ exitCode: 0, lines: [], note: expect.stringContaining('no message') });
  });
});

test.describe('npm run dlq:replay --send', () => {
  test('one message: back on its topic with the same key, value and request id; the others stay', async () => {
    const { kafka, reject, run } = setup();
    const value = JSON.stringify(aCredit());
    await reject(JSON.stringify(aCredit()));
    const { requestId, position } = await reject(value);
    const { exitCode, lines } = await run('--send', '--message', position);
    expect(exitCode).toBe(0);
    expect(lines).toMatchObject([{ state: 'sent', requestId }]);
    const [sent, ...others] = kafka.on(TOPIC);
    expect(others).toEqual([]);
    expect([sent!.key?.toString(), sent!.value?.toString()]).toEqual([keyOf(value), value]);
    expect(sent!.headers['x-request-id']?.toString()).toBe(requestId);
    expect((await run()).lines).toHaveLength(1);
  });

  test('--all: what can pass is sent, the rest is left aside and told by the exit code', async () => {
    const { kafka, reject, run } = setup();
    await reject(JSON.stringify(aCredit()));
    await reject('');
    await reject(JSON.stringify(aCredit()));
    const { exitCode, lines, note } = await run('--send', '--all');
    expect(exitCode).toBe(3);
    expect(lines.map(({ state }) => state).sort()).toEqual(['left-aside', 'sent', 'sent']);
    expect(note).toContain('2 sent, 1 left aside');
    expect(kafka.on(TOPIC)).toHaveLength(2);
  });

  test('a second run sends nothing again', async () => {
    const { kafka, reject, run } = setup();
    const { position } = await reject(JSON.stringify(aCredit()));
    await run('--send', '--all');
    expect(await run('--send', '--all')).toMatchObject({ exitCode: 0, lines: [] });
    expect(await run('--send', '--message', position)).toMatchObject({
      exitCode: 0,
      lines: [{ state: 'already-replayed' }],
    });
    expect(kafka.on(TOPIC)).toHaveLength(1);
  });

  test('stopped between the two writes: nothing lost, the message is sent again and credited once', async () => {
    const { kafka, reject, run, startWorker } = setup();
    const events = [aCredit(), aCredit()];
    for (const event of events) await reject(JSON.stringify(event));
    kafka.onSend = topic => {
      if (topic === DLQ) throw new Error('cut');
    };
    await expect(run('--send', '--all')).rejects.toThrow('cut');
    expect(kafka.on(TOPIC)).toHaveLength(1);

    kafka.onSend = () => undefined;
    expect((await run('--send', '--all')).exitCode).toBe(0);
    expect(kafka.on(TOPIC)).toHaveLength(3);
    const ledger = new InMemoryLedgerRepository();
    const worker = await startWorker(ledger);
    expect(ledger.entries.map(e => e.eventId).sort()).toEqual(events.map(e => e.eventId).sort());
    expect(worker.stats).toEqual({ processed: 2, duplicates: 1, deadLettered: 0 });
  });

  test('a pay-in credited already gets no second entry', async () => {
    const { kafka, reject, run, startWorker } = setup();
    const ledger = new InMemoryLedgerRepository();
    const value = JSON.stringify(aCredit());
    kafka.store(TOPIC, { key: keyOf(value)!, value });
    const worker = await startWorker(ledger);
    expect(ledger.entries).toHaveLength(1);

    await reject(value);
    expect((await run('--send', '--all')).exitCode).toBe(0);
    await kafka.allRead();
    expect(worker.stats).toEqual({ processed: 1, duplicates: 1, deadLettered: 0 });
    expect(ledger.entries).toHaveLength(1);
  });

  test('rejected again: --all does not send it a second time, only a person who names it does', async () => {
    const { kafka, reject, run, startWorker } = setup();
    const refusing = new InMemoryLedgerRepository();
    refusing.record = () => Promise.reject(new EventRefused('SQLSTATE 23514'));
    await startWorker(refusing);
    await reject(JSON.stringify(aCredit()));
    await run('--send', '--all');
    await kafka.allRead();

    const again = await run('--send', '--all');
    expect(again.exitCode).toBe(3);
    expect(again.lines).toMatchObject([{ state: 'left-aside', replays: 1, why: expect.stringContaining('--message') }]);
    expect(kafka.on(TOPIC)).toHaveLength(1);

    const [{ partition, offset }] = again.lines as [{ partition: number; offset: string }];
    expect((await run('--send', '--message', `${partition}:${offset}`)).exitCode).toBe(0);
    await kafka.allRead();
    expect((await run()).lines).toMatchObject([{ state: 'left-aside', replays: 2 }]);
  });

  test('a position without a message: nothing sent, told by the exit code', async () => {
    const { reject, run } = setup();
    await reject(JSON.stringify(aCredit()));
    expect(await run('--send', '--message', '0:99')).toMatchObject({
      exitCode: 3,
      lines: [],
      note: expect.stringContaining('no message at 0:99'),
    });
  });

  for (const args of [
    ['--send'],
    ['--send', '--all', '--message', '0:1'],
    ['--message', 'abc'],
    ['--message', '0:-1'],
    ['--sned'],
    ['all'],
  ]) {
    test(`"${args.join(' ')}" is refused before anything is read`, async () => {
      const { reject, run } = setup();
      await reject(JSON.stringify(aCredit()));
      expect(await run(...args)).toMatchObject({ exitCode: 2, lines: [], note: expect.stringContaining('Usage') });
    });
  }
});

test('the queue stops answering: the reading gives up by itself, nothing is sent', async () => {
  const { kafka, reject, run } = setup();
  await reject(JSON.stringify(aCredit()));
  kafka.silent = true;
  await expect(run('--send', '--all')).rejects.toThrow(/not read to its end/);
  expect(kafka.on(TOPIC)).toEqual([]);
});
