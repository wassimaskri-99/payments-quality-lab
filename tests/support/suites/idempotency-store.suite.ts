import { expect, type test as baseTest } from '@playwright/test';
import type { IdempotencyRecords } from '@payments-api/infrastructure/idempotency/idempotency-records';
import { LeasedIdempotencyStore } from '@payments-api/infrastructure/idempotency/leased-idempotency-store';

// One suite for the port IdempotencyStore, run against the in-memory records (unit) and against PostgreSQL
// (persistence): both adapters must behave the same, or the unit tests of the use cases prove nothing.
const LEASE_MS = 30_000;
const TTL_MS = 24 * 3_600_000;
const WAIT_MS = 5_000;
const A = 'a'.repeat(64);
const B = 'b'.repeat(64);

let sequence = 0;
const newKey = () => `suite-key-${process.pid}-${Date.now()}-${String(++sequence).padStart(4, '0')}`;

class ManualClock {
  private ms = Date.parse('2026-12-18T10:00:00.000Z');
  now = () => new Date(this.ms);
  advance(ms: number) {
    this.ms += ms;
  }
}

/** A promise the test settles itself: "Mangopay has not answered yet". */
function pending<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const text = {
  encode: (value: string) => ({ value }),
  decode: (raw: unknown) => (raw as { value: string }).value,
};

export function idempotencyStoreSuite(test: typeof baseTest, adapter: string, records: () => IdempotencyRecords) {
  /** waitingMovesTime: each pause of a waiter moves the clock, so a bounded wait ends without real waiting. */
  const setup = (opts: { waitingMovesTime?: boolean } = {}) => {
    const clock = new ManualClock();
    const store = new LeasedIdempotencyStore<string>({
      records: records(),
      codec: text,
      clock,
      sleep: async ms => {
        if (opts.waitingMovesTime) clock.advance(ms);
        await new Promise(resolve => setImmediate(resolve));
      },
      policy: { leaseMs: LEASE_MS, ttlMs: TTL_MS, waitMs: WAIT_MS },
    });
    return { clock, store };
  };

  test.describe(`IdempotencyStore contract — ${adapter}`, () => {
    test('the first call runs the work, the same key and body replays its result', async () => {
      const { store } = setup();
      const key = newKey();
      expect(await store.run(key, A, async () => 'one')).toEqual({ kind: 'first', value: 'one' });
      expect(await store.run(key, A, async () => 'two')).toEqual({ kind: 'replay', value: 'one' });
    });

    test('the same key with another body is a conflict and runs nothing', async () => {
      const { store } = setup();
      const key = newKey();
      let runs = 0;
      await store.run(key, A, async () => 'one');
      expect(await store.run(key, B, async () => String(++runs))).toEqual({ kind: 'conflict' });
      expect(runs).toBe(0);
    });

    test('another body is refused at once while the first call is still running (no wait)', async () => {
      const { store, clock } = setup({ waitingMovesTime: true });
      const key = newKey();
      const provider = pending<string>();
      const started = pending<undefined>();
      const first = store.run(key, A, () => {
        started.resolve(undefined);
        return provider.promise;
      });
      await started.promise;
      const before = clock.now();
      expect(await store.run(key, B, async () => 'never')).toEqual({ kind: 'conflict' });
      expect(clock.now()).toEqual(before);
      provider.resolve('one');
      await first;
    });

    test('20 concurrent calls run the work once: 1 first, 19 replays', async () => {
      const { store } = setup();
      const key = newKey();
      let runs = 0;
      const outcomes = await Promise.all(
        Array.from({ length: 20 }, () =>
          store.run(key, A, async () => {
            await new Promise(resolve => setImmediate(resolve));
            return `run ${++runs}`;
          }),
        ),
      );
      expect(runs).toBe(1);
      expect(outcomes.filter(o => o.kind === 'first')).toHaveLength(1);
      expect(outcomes.filter(o => o.kind === 'replay')).toHaveLength(19);
      expect(new Set(outcomes.map(o => ('value' in o ? o.value : o.kind)))).toEqual(new Set(['run 1']));
    });

    test('a failed work is forgotten: the error comes out and the same key can be used again', async () => {
      const { store } = setup();
      const key = newKey();
      await expect(store.run(key, A, () => Promise.reject(new Error('Mangopay down')))).rejects.toThrow(
        'Mangopay down',
      );
      expect(await store.run(key, A, async () => 'second try')).toEqual({ kind: 'first', value: 'second try' });
    });

    test('a wait that lasts too long ends with in_progress and the time left on the lease', async () => {
      const { store } = setup({ waitingMovesTime: true });
      const key = newKey();
      const provider = pending<string>();
      const started = pending<undefined>();
      const first = store.run(key, A, () => {
        started.resolve(undefined);
        return provider.promise;
      });
      await started.promise;

      const outcome = await store.run(key, A, async () => 'never');

      expect(outcome.kind).toBe('in_progress');
      const retryAfterMs = outcome.kind === 'in_progress' ? outcome.retryAfterMs : -1;
      expect(retryAfterMs).toBeGreaterThan(0);
      expect(retryAfterMs).toBeLessThanOrEqual(LEASE_MS - WAIT_MS);
      provider.resolve('one');
      await first;
    });

    test('an orphan reservation (process killed during the call) is taken over once its lease is over', async () => {
      const { store, clock } = setup();
      const key = newKey();
      const started = pending<undefined>();
      void store.run(key, A, () => {
        started.resolve(undefined);
        return new Promise<string>(() => undefined); // never answers: the process is dead
      });
      await started.promise;

      clock.advance(LEASE_MS);
      expect(await store.run(key, A, async () => 'taken over')).toEqual({ kind: 'first', value: 'taken over' });
    });

    test('an orphan reservation is not taken over by another body', async () => {
      const { store, clock } = setup();
      const key = newKey();
      const started = pending<undefined>();
      void store.run(key, A, () => {
        started.resolve(undefined);
        return new Promise<string>(() => undefined);
      });
      await started.promise;
      clock.advance(LEASE_MS);
      expect(await store.run(key, B, async () => 'never')).toEqual({ kind: 'conflict' });
    });

    test('a slow call that lost its lease never overwrites the result of the call that took over', async () => {
      const { store, clock } = setup();
      const key = newKey();
      const provider = pending<string>();
      const started = pending<undefined>();
      const slow = store.run(key, A, () => {
        started.resolve(undefined);
        return provider.promise;
      });
      await started.promise;
      clock.advance(LEASE_MS);
      await store.run(key, A, async () => 'winner');

      provider.resolve('late');

      expect(await slow).toEqual({ kind: 'replay', value: 'winner' });
      expect(await store.run(key, A, async () => 'never')).toEqual({ kind: 'replay', value: 'winner' });
    });

    test('a slow call that fails after losing its lease does not delete the new result', async () => {
      const { store, clock } = setup();
      const key = newKey();
      const provider = pending<string>();
      const started = pending<undefined>();
      const slow = store.run(key, A, () => {
        started.resolve(undefined);
        return provider.promise;
      });
      await started.promise;
      clock.advance(LEASE_MS);
      await store.run(key, A, async () => 'winner');
      provider.reject(new Error('too late'));
      await expect(slow).rejects.toThrow('too late');
      expect(await store.run(key, A, async () => 'never')).toEqual({ kind: 'replay', value: 'winner' });
    });

    test('a slow call whose key was taken over then freed asks for a retry, without running the work again', async () => {
      const { store, clock } = setup();
      const key = newKey();
      const provider = pending<string>();
      const started = pending<undefined>();
      let runs = 0;
      const slow = store.run(key, A, () => {
        started.resolve(undefined);
        runs++;
        return provider.promise;
      });
      await started.promise;
      clock.advance(LEASE_MS);
      await expect(store.run(key, A, () => Promise.reject(new Error('refused')))).rejects.toThrow('refused');
      provider.resolve('late');
      expect(await slow).toEqual({ kind: 'in_progress', retryAfterMs: 0 });
      expect(runs).toBe(1);
      expect(await store.run(key, A, async () => 'retry')).toEqual({ kind: 'first', value: 'retry' });
    });

    test('a result is replayed until its TTL, then the key is free again', async () => {
      const { store, clock } = setup();
      const key = newKey();
      await store.run(key, A, async () => 'one');
      clock.advance(TTL_MS - 1);
      expect((await store.run(key, A, async () => 'two')).kind).toBe('replay');
      clock.advance(1);
      expect(await store.run(key, B, async () => 'new body')).toEqual({ kind: 'first', value: 'new body' });
    });

    test('the purge deletes expired keys only', async () => {
      const { store, clock } = setup();
      const [old, recent] = [newKey(), newKey()];
      await store.run(old, A, async () => 'old');
      clock.advance(TTL_MS / 2);
      await store.run(recent, A, async () => 'recent');
      clock.advance(TTL_MS / 2);

      expect(await store.purgeExpired()).toBeGreaterThanOrEqual(1);
      expect(await store.purgeExpired()).toBe(0);
      expect(await store.run(recent, A, async () => 'never')).toEqual({ kind: 'replay', value: 'recent' });
    });
  });
}
