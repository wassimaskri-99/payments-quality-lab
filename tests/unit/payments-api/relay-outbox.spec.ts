import { test, expect } from '@playwright/test';
import { ApplicationError } from '@payments-api/application/application-error';
import { RelayOutbox } from '@payments-api/application/use-cases/relay-outbox';
import { startRelayLoop } from '@payments-api/infrastructure/messaging/relay-loop';
import { anEvent } from '@support/payment-events';
import { FakePendingEvents, FakePublisher, RecordingMetrics, context } from './fakes';

test.describe('RelayOutbox use case (unit)', () => {
  function setup(events: number) {
    const pendingEvents = new FakePendingEvents(Array.from({ length: events }, () => anEvent()));
    const publisher = new FakePublisher();
    const metrics = new RecordingMetrics();
    return { publisher, metrics, relay: new RelayOutbox({ pendingEvents, publisher, metrics, batchSize: 2 }) };
  }
  const valuesOf = (metrics: RecordingMetrics, name: string) =>
    metrics.recorded.filter(m => m.name === name).map(m => m.value);

  test('publishes one batch, counts it and reports what is left', async () => {
    const { publisher, metrics, relay } = setup(3);
    expect(await relay.execute()).toEqual({ published: 2 });
    expect(publisher.sent).toHaveLength(2);
    expect(publisher.requestIds).toEqual([context().requestId, context().requestId]);
    expect(valuesOf(metrics, 'outbox_published_total')).toEqual([1, 1]);
    expect(valuesOf(metrics, 'outbox_pending')).toEqual([1]);
    expect(valuesOf(metrics, 'outbox_oldest_age_seconds')).toEqual([expect.any(Number)]);
  });

  test('a refused event is not counted as published and stays in the backlog', async () => {
    const { publisher, metrics, relay } = setup(1);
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
    // the pauses that were asked for, not the time they took: exact on any machine (7, 14 and 23 ms are only used here)
    const realSetTimeout = globalThis.setTimeout;
    const pauses: number[] = [];
    globalThis.setTimeout = ((run: () => void, ms: number) => {
      if ([7, 14, 23].includes(ms)) pauses.push(ms);
      return realSetTimeout(run, ms);
    }) as typeof setTimeout;
    try {
      let calls = 0;
      const stop = startRelayLoop({
        intervalMs: 7,
        maxPauseMs: 23,
        onFailure: () => undefined,
        relay: () => Promise.resolve({ published: 0, failure: ++calls < 4 ? { reason: 'broker down' } : undefined }),
      });
      await expect.poll(() => pauses.length).toBeGreaterThanOrEqual(4);
      await stop();
      expect(pauses.slice(0, 4)).toEqual([14, 23, 23, 7]); // the 4th batch did not fail: back to the interval
    } finally {
      globalThis.setTimeout = realSetTimeout;
    }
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
