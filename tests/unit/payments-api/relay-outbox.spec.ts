import { test, expect } from '@playwright/test';
import { ApplicationError } from '@payments-api/application/application-error';
import { RelayOutbox } from '@payments-api/application/use-cases/relay-outbox';
import { startRelayLoop } from '@payments-api/infrastructure/messaging/relay-loop';
import { InMemoryEvents } from '@payments-api/infrastructure/persistence/in-memory/in-memory-events';
import { Journal } from '@payments-api/infrastructure/persistence/in-memory/journal';
import { anEvent } from '@support/payment-events';
import { FakePublisher, RecordingMetrics, context } from './fakes';

test.describe('RelayOutbox use case (unit)', () => {
  async function setup(events: number) {
    const pendingEvents = new InMemoryEvents();
    const journal = new Journal();
    for (let i = 0; i < events; i++) await pendingEvents.outboxIn(journal).add(anEvent(), context());
    journal.commit();
    const publisher = new FakePublisher();
    const metrics = new RecordingMetrics();
    return { publisher, metrics, relay: new RelayOutbox({ pendingEvents, publisher, metrics, batchSize: 2 }) };
  }
  const valuesOf = (metrics: RecordingMetrics, name: string) =>
    metrics.recorded.filter(m => m.name === name).map(m => m.value);

  test('publishes one batch, counts it and reports what is left', async () => {
    const { publisher, metrics, relay } = await setup(3);
    expect(await relay.execute()).toEqual({ published: 2 });
    expect(publisher.sent).toHaveLength(2);
    expect(publisher.requestIds).toEqual([context().requestId, context().requestId]);
    expect(valuesOf(metrics, 'outbox_published_total')).toEqual([1, 1]);
    expect(valuesOf(metrics, 'outbox_pending')).toEqual([1]);
    expect(valuesOf(metrics, 'outbox_oldest_age_seconds')).toEqual([expect.any(Number)]);
  });

  test('a refused event is not counted as published and stays in the backlog', async () => {
    const { publisher, metrics, relay } = await setup(1);
    publisher.failures = 1;
    expect(await relay.execute()).toEqual({
      published: 0,
      failure: { reason: 'broker down', eventId: expect.any(String), requestId: context().requestId },
    });
    expect(valuesOf(metrics, 'outbox_published_total')).toEqual([]);
    expect(valuesOf(metrics, 'outbox_pending')).toEqual([1]);
    expect(await relay.execute()).toEqual({ published: 1 });
  });
});

test.describe('Relay loop (unit)', () => {
  const settings = { intervalMs: 1, maxPauseMs: 4, onFailure: () => undefined };

  test('goes on after failures of any kind and reports each reason', async () => {
    const reasons: string[] = [];
    let calls = 0;
    const answers = [
      () => Promise.reject(new ApplicationError('STORAGE_UNAVAILABLE', 'retry later', { reason: '57P01' })),
      () => Promise.reject('not an Error'),
      () => Promise.resolve({ published: 1, failure: { reason: 'broker down' } }),
    ];
    const stop = startRelayLoop({
      ...settings,
      relay: () => answers[calls++]?.() ?? Promise.resolve({ published: 0 }),
      onFailure: ({ reason }) => reasons.push(reason),
    });
    await expect.poll(() => calls).toBeGreaterThan(5);
    await stop();
    expect(reasons).toEqual(['STORAGE_UNAVAILABLE (57P01)', 'unknown error', 'broker down']);
  });

  test('does not pause while there is something to publish, then waits for the interval', async () => {
    let calls = 0;
    const stop = startRelayLoop({
      ...settings,
      intervalMs: 3_600_000,
      relay: () => Promise.resolve({ published: ++calls < 5 ? 1 : 0 }),
    });
    await expect.poll(() => calls).toBe(5);
    await stop(); // wakes the loop up: no need to wait for the hour
    expect(calls).toBe(5);
  });

  test('a failure lengthens the pause, up to the maximum', async () => {
    const callTimes: number[] = [];
    const stop = startRelayLoop({
      intervalMs: 20,
      maxPauseMs: 60,
      onFailure: () => undefined,
      relay: () => {
        callTimes.push(performance.now());
        return Promise.resolve({ published: 0, failure: { reason: 'broker down' } });
      },
    });
    await expect.poll(() => callTimes.length, { intervals: [10] }).toBeGreaterThanOrEqual(4);
    await stop();
    const pauses = callTimes.slice(1, 4).map((time, i) => time - callTimes[i]!);
    // timers are never early (1 ms of rounding); they may be late on a busy machine
    for (const [i, expected] of [40, 60, 60].entries()) expect(pauses[i]).toBeGreaterThanOrEqual(expected - 1);
  });

  test('a batch that publishes something and fails does not lengthen the pause', async () => {
    let calls = 0;
    const started = performance.now();
    const stop = startRelayLoop({
      intervalMs: 1,
      maxPauseMs: 3_600_000, // 2^24 ms would be reached: the test would time out
      onFailure: () => undefined,
      relay: () => Promise.resolve({ published: ++calls, failure: { reason: 'message refused' } }),
    });
    await expect.poll(() => calls, { intervals: [5] }).toBeGreaterThan(24);
    await stop();
    expect(performance.now() - started).toBeLessThan(5_000);
  });

  test('stop waits for the running batch, and no other one starts', async () => {
    let finishBatch!: () => void;
    let calls = 0;
    const stop = startRelayLoop({
      ...settings,
      relay: () => {
        calls++;
        return new Promise(resolve => (finishBatch = () => resolve({ published: 1 })));
      },
    });
    let stopped = false;
    const stopping = stop().then(() => (stopped = true));
    await new Promise(resolve => setImmediate(resolve));
    expect(stopped).toBe(false);
    finishBatch();
    await stopping;
    expect(calls).toBe(1);
  });
});
