import { expect, test } from '@playwright/test';
import { startPassLoop } from '@payments-api/infrastructure/pass-loop';

test.describe('Pass loop (unit)', () => {
  test('a first pass at once, then others, also after a failure, never two at the same time', async () => {
    const errors: unknown[] = [];
    let [passes, running, most] = [0, 0, 0];
    const loop = startPassLoop({
      intervalMs: 1,
      onError: error => errors.push((error as Error).message),
      pass: async () => {
        most = Math.max(most, ++running);
        await new Promise(resolve => setImmediate(resolve));
        running--;
        if (++passes === 1) throw new Error('database down');
      },
    });
    expect(running).toBe(1);
    await expect.poll(() => passes).toBeGreaterThan(3);
    loop.stop();
    await loop.ended;
    expect(errors).toEqual(['database down']);
    expect(most).toBe(1);
  });

  test('stopped during the pause: ends at once, no other pass', async () => {
    let passes = 0;
    const loop = startPassLoop({ intervalMs: 3_600_000, onError: () => undefined, pass: async () => void passes++ });
    await new Promise(resolve => setImmediate(resolve));
    loop.stop();
    await loop.ended;
    expect(passes).toBe(1);
  });

  test('stopped during a pass: the pass is told, and waited for', async () => {
    let finish: () => void = () => undefined;
    let told = false;
    const loop = startPassLoop({
      intervalMs: 1,
      onError: () => undefined,
      pass: async stop => {
        await new Promise<void>(resolve => (finish = resolve));
        told = stop.aborted;
      },
    });
    let ended = false;
    void loop.ended.then(() => (ended = true));
    loop.stop();
    await new Promise(resolve => setImmediate(resolve));
    expect(ended).toBe(false);
    finish();
    await loop.ended;
    expect(told).toBe(true);
  });
});
