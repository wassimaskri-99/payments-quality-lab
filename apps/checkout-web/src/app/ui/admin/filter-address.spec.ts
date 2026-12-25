import type { PaymentFilters } from '../../domain/payment-filters';
import { fromAddress, toAddress, typedFilters } from './filter-address';

describe('the filters in the address', () => {
  const filters: PaymentFilters = {
    id: 'pay_0123456789ab',
    payerId: 'usr_0123456789ab',
    status: 'SUCCEEDED',
    refundStatus: 'CREATED',
    currency: 'EUR',
    minInCents: 1050,
    maxInCents: 1_000_000,
    fromDay: '2026-12-01',
    toDay: '2026-12-25',
  };

  it('are read back as they were written', () => {
    expect(fromAddress(toAddress(filters))).toEqual(filters);
    expect(toAddress(filters)).toMatchObject({ statut: 'SUCCEEDED', min: '10,50', du: '2026-12-01' });
  });

  it('no filter, no parameter, an empty form', () => {
    expect(toAddress({})).toEqual({});
    expect(fromAddress({})).toEqual({});
    expect(new Set(Object.values(typedFilters({})))).toEqual(new Set(['']));
  });

  it('ignores what was written by hand and means nothing', () => {
    expect(fromAddress({ statut: 'PAID', devise: ['EUR', 'USD'], min: '-1', other: 'x', au: '2026-12-25' })).toEqual({
      toDay: '2026-12-25',
    });
  });
});
