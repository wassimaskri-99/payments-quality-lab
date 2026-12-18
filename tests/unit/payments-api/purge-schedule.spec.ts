import { test, expect } from '@playwright/test';
import { startPurge } from '@payments-api/infrastructure/idempotency/purge-schedule';

test.describe('Purge schedule (unit)', () => {
  test('purges at once, then again and again, also after a failure, until it is stopped', async () => {
    const events: string[] = [];
    let calls = 0;
    const stop = startPurge({
      purge: () => (++calls === 1 ? Promise.reject(new Error('database down')) : Promise.resolve(calls)),
      intervalMs: 1,
      onPurged: deleted => events.push(`deleted ${deleted}`),
      onError: error => events.push((error as Error).message),
    });
    await expect.poll(() => events.slice(0, 3)).toEqual(['database down', 'deleted 2', 'deleted 3']);
    stop();
    const callsWhenStopped = calls;
    // another schedule with the same interval runs 5 times: the stopped one would have run too
    let witness = 0;
    const stopWitness = startPurge({
      purge: () => Promise.resolve(++witness),
      intervalMs: 1,
      onPurged: () => undefined,
      onError: () => undefined,
    });
    await expect.poll(() => witness).toBeGreaterThan(5);
    stopWitness();
    expect(calls).toBe(callsWhenStopped);
  });

  test('the first purge does not wait for the interval (an API restarted often would never purge)', async () => {
    let calls = 0;
    const stop = startPurge({
      purge: () => Promise.resolve(++calls),
      intervalMs: 3_600_000,
      onPurged: () => undefined,
      onError: () => undefined,
    });
    expect(calls).toBe(1);
    stop();
  });
});
