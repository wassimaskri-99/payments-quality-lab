import { expect, test } from '@playwright/test';
import { RateLimiter } from '@payments-api/interface/http/rate-limiter';

/** A limiter and a clock that only moves when told. */
function aLimiter({ perMinute = 20, maxCallers = 100 } = {}) {
  let now = Date.parse('2027-01-01T12:00:00.000Z');
  const limiter = new RateLimiter({ perMinute, maxCallers, clock: { now: () => new Date(now) } });
  const waits = (caller: string, calls: number) => Array.from({ length: calls }, () => limiter.take(caller));
  return { limiter, waits, pass: (ms: number) => void (now += ms) };
}
const accepted = (calls: number) => Array<undefined>(calls).fill(undefined);

test.describe('RateLimiter (unit)', () => {
  for (const perMinute of [1, 7, 20, 1_000_000]) {
    test(`${perMinute} a minute: the whole allowance at once if the caller wants, and not one more`, () => {
      const { limiter } = aLimiter({ perMinute });
      let refused = 0;
      for (let i = 0; i < perMinute; i++) if (limiter.take('ada') !== undefined) refused++;
      expect(refused).toBe(0);
      expect(limiter.take('ada')).toBe(Math.ceil(60 / perMinute));
    });
  }

  test('the wait that is told is enough, and one millisecond less is not', () => {
    const { limiter, waits, pass } = aLimiter(); // one more call every 3 s
    waits('ada', 20);
    pass(1000);
    expect(limiter.take('ada')).toBe(2);
    pass(1999);
    expect(limiter.take('ada')).toBe(1);
    pass(1);
    expect(limiter.take('ada')).toBeUndefined();
    expect(limiter.take('ada')).toBe(3);
  });

  test('a refused call costs nothing: who insists waits no longer', () => {
    const { waits, pass } = aLimiter();
    waits('ada', 200);
    pass(3000);
    expect(waits('ada', 2)).toEqual([undefined, 3]);
  });

  test('after a minute of silence the whole allowance is back, never more', () => {
    const { waits, pass } = aLimiter();
    waits('ada', 20);
    pass(3_600_000);
    expect(waits('ada', 21)).toEqual([...accepted(20), 3]);
  });

  test('each caller has its own allowance', () => {
    const { limiter, waits } = aLimiter();
    waits('ada', 21);
    expect(limiter.take('grace')).toBeUndefined();
  });

  test('a clock set back by an hour blocks nobody for an hour', () => {
    const { limiter, waits, pass } = aLimiter();
    waits('ada', 20);
    pass(-3_600_000);
    expect(limiter.take('ada')).toBeUndefined();
  });

  test('ten times too many calls for an hour: never 100 refusals in a row, after which Mangopay disables a hook', () => {
    const { limiter, waits, pass } = aLimiter({ perMinute: 600 });
    waits('mangopay', 600); // nothing left to begin with
    let [inARow, longest] = [0, 0];
    for (let i = 0; i < 360_000; i++) {
      pass(10);
      inARow = limiter.take('mangopay') === undefined ? 0 : inARow + 1;
      longest = Math.max(longest, inARow);
    }
    expect(longest).toBe(9);
  });

  test('an attacker who changes address does not fill the memory: the one silent for the longest is forgotten', () => {
    const { limiter, waits } = aLimiter({ perMinute: 1, maxCallers: 3 });
    for (const caller of ['a', 'b', 'c']) limiter.take(caller);
    expect(limiter.size).toBe(3);
    limiter.take('d');
    expect(limiter.size).toBe(3);
    expect(['b', 'c', 'd'].map(caller => limiter.take(caller))).toEqual([60, 60, 60]);
    expect(waits('a', 1)).toEqual(accepted(1));
  });

  test('who calls again is the latest one', () => {
    const { limiter } = aLimiter({ perMinute: 2, maxCallers: 2 });
    for (const caller of ['a', 'b', 'a', 'c']) limiter.take(caller); // b leaves
    expect(limiter.take('a')).toBe(30);
  });

  test('who has its whole allowance back is forgotten, without waiting for a full memory', () => {
    const { limiter, waits, pass } = aLimiter();
    waits('a', 20);
    pass(30_000);
    waits('b', 1);
    pass(30_000);
    limiter.take('c');
    expect(limiter.size).toBe(2);
  });
});
