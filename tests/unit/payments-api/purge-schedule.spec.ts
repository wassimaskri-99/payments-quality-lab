import { test, expect } from '@playwright/test';
import { startPurge } from '@payments-api/infrastructure/idempotency/purge-schedule';

test.describe('Purge schedule (unit)', () => {
  test('purges again and again, also after a failure, until it is stopped', async () => {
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
    await new Promise(resolve => setImmediate(() => setImmediate(resolve)));
    expect(calls).toBe(callsWhenStopped);
  });
});
