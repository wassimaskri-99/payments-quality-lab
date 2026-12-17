import { test, expect } from '@playwright/test';
import { IdempotencyStore } from '../../services/payments-api/src/idempotency/idempotency-store';

test.describe('IdempotencyStore (unit)', () => {
  test('first call runs the work, same key + same body replays it', async () => {
    const store = new IdempotencyStore<string>();
    let runs = 0;
    const work = async () => `result-${++runs}`;
    expect(await store.run('k', { a: 1 }, work)).toEqual({ kind: 'first', value: 'result-1' });
    expect(await store.run('k', { a: 1 }, work)).toEqual({ kind: 'replay', value: 'result-1' });
    expect(runs).toBe(1);
  });

  test('same key + other body is a conflict and the work does not run', async () => {
    const store = new IdempotencyStore<string>();
    let runs = 0;
    await store.run('k', { a: 1 }, async () => `r${++runs}`);
    expect(await store.run('k', { a: 2 }, async () => `r${++runs}`)).toEqual({ kind: 'conflict' });
    expect(runs).toBe(1);
  });

  test('concurrent calls with the same key run the work once', async () => {
    const store = new IdempotencyStore<number>();
    let runs = 0;
    const slow = () => new Promise<number>(resolve => setTimeout(() => resolve(++runs), 20));
    const results = await Promise.all([1, 2, 3].map(() => store.run('k', {}, slow)));
    expect(runs).toBe(1);
    expect(results.map(r => r.kind).sort()).toEqual(['first', 'replay', 'replay']);
  });

  test('a failed work is forgotten so the client can retry with the same key', async () => {
    const store = new IdempotencyStore<string>();
    await expect(store.run('k', {}, () => Promise.reject(new Error('provider down')))).rejects.toThrow('provider down');
    expect(await store.run('k', {}, async () => 'ok')).toEqual({ kind: 'first', value: 'ok' });
  });
});
