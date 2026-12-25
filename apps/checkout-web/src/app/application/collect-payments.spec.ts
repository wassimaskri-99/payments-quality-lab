import { CollectPayments } from './collect-payments';
import { aRecord, FakeAdminGateway } from './fake-admin-gateway';
import { PaymentsFailure } from './payments-gateway';

const records = ['pay_1', 'pay_2', 'pay_3', 'pay_4', 'pay_5'].map(id => aRecord(id)); // the fake gives them two by two
const idsOf = (result: Awaited<ReturnType<CollectPayments['execute']>>) =>
  result.kind === 'done' && [result.value.items.map(({ payment }) => payment.id), result.value.complete];

describe('CollectPayments', () => {
  it('reads all the pages, with the same filters and the largest size', async () => {
    const gateway = new FakeAdminGateway(...records);
    const result = await new CollectPayments(gateway).execute({ status: 'SUCCEEDED' });
    expect(idsOf(result)).toEqual([['pay_1', 'pay_2', 'pay_3', 'pay_4', 'pay_5'], true]);
    expect(gateway.searches).toEqual(Array.from({ length: 3 }, () => ({ status: 'SUCCEEDED' })));
    expect(gateway.sizes).toEqual([100, 100, 100]);
  });

  it.each([
    ['a limit in the middle of a page', 3, ['pay_1', 'pay_2', 'pay_3'], false],
    ['a limit at the end of a page that has a next one', 4, ['pay_1', 'pay_2', 'pay_3', 'pay_4'], false],
    ['exactly as many as the limit', 5, ['pay_1', 'pay_2', 'pay_3', 'pay_4', 'pay_5'], true],
  ])('%s', async (_, most, ids, complete) => {
    const result = await new CollectPayments(new FakeAdminGateway(...records), most).execute({});
    expect(idsOf(result)).toEqual([ids, complete]);
  });

  it('nothing found: an empty list', async () => {
    expect(idsOf(await new CollectPayments(new FakeAdminGateway()).execute({}))).toEqual([[], true]);
  });

  it('a page that cannot be read fails it all: never a part taken for the whole', async () => {
    const gateway = new FakeAdminGateway(...records);
    const search = gateway.searchPayments.bind(gateway);
    gateway.searchPayments = (filters, after, size) => {
      if (after === '2') gateway.failNext(new PaymentsFailure('unavailable'));
      return search(filters, after, size);
    };
    expect(await new CollectPayments(gateway).execute({})).toMatchObject({
      kind: 'failed',
      failure: { kind: 'unavailable' },
    });
  });
});
