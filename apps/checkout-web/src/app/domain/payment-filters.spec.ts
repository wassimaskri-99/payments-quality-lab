import { checkFilters, dayOf, type RawFilters, startOfDay } from './payment-filters';

describe('checkFilters', () => {
  it('an empty form is no filter at all', () => {
    expect(checkFilters({ id: '', status: ' ', minInCents: '' })).toEqual({ filters: {}, problems: {} });
  });

  it('reads every filter', () => {
    const raw = {
      id: ' payin_m_01J-X ',
      payerId: 'usr_0123456789ab',
      status: 'FAILED',
      refundStatus: 'CREATED',
      currency: 'GBP',
      minInCents: '10,5',
      maxInCents: '1 000',
      fromDay: '2026-12-01',
      toDay: '2026-12-01',
    } satisfies RawFilters;
    expect(checkFilters(raw)).toEqual({
      filters: { ...raw, id: 'payin_m_01J-X', minInCents: 1050, maxInCents: 100_000 },
      problems: {},
    });
  });

  it.each([
    ['id', 'ada@example.com'],
    ['id', 'a'.repeat(129)],
    ['payerId', 'usr_1'],
    ['status', 'PAID'],
    ['refundStatus', 'created'],
    ['currency', 'CHF'],
    ['minInCents', '0'],
    ['maxInCents', 'cent'],
    ['fromDay', '2026-02-31'],
    ['toDay', '25/12/2026'],
  ])('%s "%s" is told and not used', (name, value) => {
    expect(checkFilters({ [name]: value, currency: name === 'currency' ? value : 'EUR' })).toEqual({
      filters: name === 'currency' ? {} : { currency: 'EUR' },
      problems: { [name]: 'invalid' },
    });
  });

  it('a maximum below the minimum, an end before the beginning', () => {
    expect(checkFilters({ minInCents: '10', maxInCents: '9,99' }).problems).toEqual({ maxInCents: 'order' });
    expect(checkFilters({ minInCents: '10', maxInCents: '10' }).problems).toEqual({});
    expect(checkFilters({ fromDay: '2026-12-02', toDay: '2026-12-01' }).problems).toEqual({ toDay: 'order' });
  });
});

it('a day begins at midnight where the person is, and the next one also after a month or a year', () => {
  expect(startOfDay('2026-12-31')).toEqual(new Date(2026, 11, 31));
  expect(startOfDay('2026-12-31', 1)).toEqual(new Date(2027, 0, 1));
  expect(dayOf(new Date(2026, 0, 5, 23, 59))).toBe('2026-01-05');
});
