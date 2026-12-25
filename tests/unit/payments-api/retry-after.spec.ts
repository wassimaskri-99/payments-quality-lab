import { test, expect } from '@playwright/test';
import { retryAfterMs } from '@payments-api/infrastructure/mangopay/retry-after';

const NOW = new Date('2026-12-25T10:00:00.000Z');

test.describe('retryAfterMs (unit)', () => {
  for (const [header, ms] of [
    ['1', 1000],
    ['120', 120_000],
    [' 2 ', 2000],
    ['Fri, 25 Dec 2026 10:00:03 GMT', 3000],
  ] as const) {
    test(`"${header}" asks to wait ${ms} ms`, () => {
      expect(retryAfterMs(header, NOW)).toBe(ms);
    });
  }

  for (const header of [
    null,
    '',
    '0',
    '-1',
    '1.5',
    '1e3',
    '0x10',
    'soon',
    '2026-12-25T10:00:03Z',
    'Fri, 99 Foo 2026 10:00:03 GMT',
    'Fri, 25 Dec 2026 10:00:00 GMT', // now
    'Fri, 25 Dec 2026 09:59:59 GMT', // over
  ]) {
    test(`${JSON.stringify(header)} asks for nothing usable`, () => {
      expect(retryAfterMs(header, NOW)).toBeUndefined();
    });
  }
});
