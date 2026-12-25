import { expect, type test as baseTest } from '@playwright/test';
import type { PayerRepository } from '@payments-api/application/ports/payer-repository';
import type { Position } from '@payments-api/application/ports/page-request';
import type { PayinFilter } from '@payments-api/application/ports/payin-repository';
import type { UnitOfWork } from '@payments-api/application/ports/unit-of-work';
import { ListAllPayins } from '@payments-api/application/use-cases/list-all-payins';
import { ListPayers } from '@payments-api/application/use-cases/list-payers';
import type { Payer } from '@payments-api/domain/payer/payer';
import { type Payin, settlePayin } from '@payments-api/domain/payin/payin';
import { type Currency, Money } from '@payments-api/domain/payin/value-objects';
import { aContext, aPayin } from '../payment-events';
import { aPayer } from './payer-repository.suite';

export interface ListStorage {
  readonly unitOfWork: UnitOfWork;
  readonly payers: PayerRepository;
}

const newestFirst = (a: Position, b: Position) =>
  b.createdAt.getTime() - a.createdAt.getTime() || (a.id < b.id ? 1 : -1);
const MS = Date.parse('2026-12-25T10:00:00.000Z');

// The lists of the user and admin spaces, against memory (unit) and PostgreSQL (persistence): filters, order and pages.
export function paymentListsSuite(test: typeof baseTest, adapter: string, storage: () => ListStorage) {
  const store = async (payin: Payin): Promise<Payin> => {
    await storage().unitOfWork.run(({ payins }) => payins.create(payin, aContext()));
    return payin;
  };
  const settled = async (payin: Payin, outcome: Parameters<typeof settlePayin>[1]): Promise<Payin> => {
    const ended = settlePayin(payin, outcome, new Date(payin.createdAt.getTime() + 1000));
    await storage().unitOfWork.run(({ payins }) => payins.changeStatus(ended, 'CREATED', aContext()));
    return ended;
  };
  const newPayer = () => storage().payers.save(aPayer());
  const find = (filter: PayinFilter, limit = 100, after?: Payin) =>
    storage().unitOfWork.run(({ payins }) => payins.findPage(filter, { after, limit }));

  test.describe(`Lists of pay-ins contract — ${adapter}`, () => {
    test('25 pay-ins of the same millisecond, 10 by 10, one more created after each page: none lost, none twice', async () => {
      const { id: payerId } = await newPayer();
      const stored = await Promise.all(Array.from({ length: 25 }, () => store(aPayin(payerId, new Date(MS)))));
      const list = new ListAllPayins(storage());
      const pages: string[][] = [];
      let cursor: string | undefined;
      do {
        const page = await list.execute({ payerId, limit: 10, cursor });
        pages.push(page.items.map(({ payin }) => payin.id));
        cursor = page.nextCursor;
        await store(aPayin(payerId, new Date(MS + pages.length))); // newer: belongs before the first page
      } while (cursor);
      expect(pages.map(p => p.length)).toEqual([10, 10, 5]);
      expect(pages.flat()).toEqual([...stored].sort(newestFirst).map(p => p.id));
    });

    test('exactly one full page: no other one is announced', async () => {
      const { id: payerId } = await newPayer();
      for (let i = 0; i < 3; i++) await store(aPayin(payerId, new Date(MS + i)));
      const list = new ListAllPayins(storage());
      expect(await list.execute({ payerId, limit: 3 })).not.toHaveProperty('nextCursor');
      expect(await list.execute({ payerId, limit: 2 })).toHaveProperty('nextCursor');
    });

    /** Three pay-ins of one payer, one minute apart, and one of somebody else in the middle of them. */
    const threePayins = async () => {
      const payer = await newPayer();
      const at = (minute: number, cents: number, currency: Currency) => {
        const createdAt = new Date(MS + minute * 60_000);
        return store({ ...aPayin(payer.id, createdAt), amount: Money.create(cents, currency) });
      };
      const waiting = await at(0, 1000, 'EUR');
      const paid = await settled(await at(1, 2000, 'EUR'), { status: 'SUCCEEDED' });
      const refused = await settled(await at(2, 3000, 'USD'), { status: 'FAILED', failureCode: '101101' });
      const theirs = await store(aPayin((await newPayer()).id, new Date(MS + 60_000)));
      return { payerId: payer.id, waiting, paid, refused, theirs };
    };

    test('each filter alone, and its bounds: amounts included, dates from included and to excluded', async () => {
      const { payerId, waiting, paid, refused } = await threePayins();
      for (const [what, filter, expected] of [
        ['no other filter', {}, [refused, paid, waiting]],
        ['status CREATED', { status: 'CREATED' }, [waiting]],
        ['status SUCCEEDED', { status: 'SUCCEEDED' }, [paid]],
        ['status FAILED', { status: 'FAILED' }, [refused]],
        ['EUR', { currency: 'EUR' }, [paid, waiting]],
        ['GBP', { currency: 'GBP' }, []],
        ['from 2000', { minAmount: 2000 }, [refused, paid]],
        ['from 2001', { minAmount: 2001 }, [refused]],
        ['up to 2000', { maxAmount: 2000 }, [paid, waiting]],
        ['up to 1999', { maxAmount: 1999 }, [waiting]],
        ['created from', { createdFrom: paid.createdAt }, [refused, paid]],
        ['created just after', { createdFrom: new Date(paid.createdAt.getTime() + 1) }, [refused]],
        ['created before', { createdTo: paid.createdAt }, [waiting]],
        ['created until', { createdTo: new Date(paid.createdAt.getTime() + 1) }, [paid, waiting]],
      ] as const) {
        expect(await find({ payerId, ...filter }), what).toEqual(expected);
      }
    });

    test('by id: ours or the one of Mangopay; combined, every filter must match', async () => {
      const { payerId, paid, theirs } = await threePayins();
      for (const id of [paid.id, paid.providerPayinId]) expect(await find({ id })).toEqual([paid]);
      expect(await find({ id: 'pay_unknown00000' })).toEqual([]);
      const all = {
        id: paid.id,
        payerId,
        status: 'SUCCEEDED',
        currency: 'EUR',
        minAmount: 2000,
        maxAmount: 2000,
        createdFrom: paid.createdAt,
        createdTo: new Date(paid.createdAt.getTime() + 1),
      } as const;
      expect(await find(all)).toEqual([paid]);
      for (const other of [
        { id: theirs.id },
        { payerId: theirs.payerId },
        { status: 'FAILED' },
        { currency: 'USD' },
        { minAmount: 2001 },
        { maxAmount: 1999 },
        { createdFrom: all.createdTo },
        { createdTo: all.createdFrom },
      ] as const) {
        expect(await find({ ...all, ...other }), JSON.stringify(other)).toEqual([]);
      }
    });

    test('a page comes after a pay-in, inside the filter', async () => {
      const { payerId, waiting, paid, refused } = await threePayins();
      expect(await find({ payerId }, 1, refused)).toEqual([paid]);
      expect(await find({ payerId, status: 'CREATED' }, 10, refused)).toEqual([waiting]);
      expect(await find({ payerId }, 10, waiting)).toEqual([]);
    });
  });

  test.describe(`Lists of payers contract — ${adapter}`, () => {
    test('newest first, page after page, also when several have the same millisecond; or one by its id', async () => {
      // years of its own: with PostgreSQL the other tests leave payers in the same table
      const at = (ms: number) => new Date(Date.UTC(2200, 0, 1) + ms);
      const saved: Payer[] = [];
      for (const ms of [0, 1, 1, 1, 2]) saved.push(await storage().payers.save(aPayer({ createdAt: at(ms) })));
      const ids = [...saved].sort(newestFirst).map(p => p.id);
      const list = new ListPayers(storage().payers);
      const first = await list.execute({ limit: 2 });
      expect(first.items.map(p => p.id)).toEqual(ids.slice(0, 2));
      const second = await list.execute({ limit: 3, cursor: first.nextCursor });
      expect(second.items.map(p => p.id)).toEqual(ids.slice(2));
      expect((await list.execute({ id: ids[3] })).items.map(p => p.id)).toEqual([ids[3]]);
      expect(await list.execute({ id: 'usr_unknown00000' })).toEqual({ items: [] });
    });

    test('payers are found by their ids, unknown ones left out', async () => {
      const [first, second] = [await newPayer(), await newPayer()];
      const found = await storage().payers.findByIds([first.id, aPayer().id, second.id]);
      expect([...found].sort(newestFirst)).toEqual([first, second].sort(newestFirst));
      expect(await storage().payers.findByIds([])).toEqual([]);
    });
  });
}
