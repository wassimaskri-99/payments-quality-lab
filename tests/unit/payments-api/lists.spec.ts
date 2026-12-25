import { expect, test } from '@playwright/test';
import type { Actor } from '@payments-api/application/dto/actor';
import { GetPayinDetails } from '@payments-api/application/use-cases/get-payin-details';
import { ListAllPayins } from '@payments-api/application/use-cases/list-all-payins';
import { ListPayers } from '@payments-api/application/use-cases/list-payers';
import { ListPayins } from '@payments-api/application/use-cases/list-payins';
import { toPayerView } from '@payments-api/application/dto/payer.mapper';
import { toPayinView } from '@payments-api/application/dto/payin.mapper';
import { AccountId } from '@payments-api/domain/account/value-objects';
import type { PayerId } from '@payments-api/domain/payer/value-objects';
import { aContext, aPayin } from '@support/payment-events';
import { aPayer } from '@support/suites/payer-repository.suite';
import { inMemoryStores } from './fakes';

const ADMIN: Actor = { accountId: AccountId.parse('acc_00000000000a'), role: 'admin' };
const userOf = (payerId: PayerId): Actor => ({ accountId: AccountId.parse('acc_00000000000b'), role: 'user', payerId });
const encoded = (text: string) => Buffer.from(text).toString('base64url');

/** Two payers in memory, each with 25 pay-ins, one second apart. */
async function setUp() {
  const { payers, unitOfWork } = inMemoryStores();
  const [ada, zoe] = [await payers.save(aPayer()), await payers.save(aPayer())];
  const payinsOf = async (payerId: PayerId) => {
    const stored = Array.from({ length: 25 }, (_, i) => aPayin(payerId, new Date(1_700_000_000_000 + i * 1000)));
    for (const payin of stored) await unitOfWork.run(({ payins }) => payins.create(payin, aContext()));
    return stored.reverse(); // the newest first
  };
  const stores = { payers, unitOfWork };
  return {
    ada,
    adas: await payinsOf(ada.id),
    zoes: await payinsOf(zoe.id),
    listPayins: new ListPayins(unitOfWork),
    listAll: new ListAllPayins(stores),
    listPayers: new ListPayers(payers),
    details: new GetPayinDetails(stores),
  };
}

test.describe('Lists of the user and admin spaces (unit, in-memory storage)', () => {
  test('a user sees its own pay-ins only, the newest first, 20 by default, then the others', async () => {
    const { ada, adas, listPayins } = await setUp();
    const first = await listPayins.execute({}, userOf(ada.id));
    expect(first.items).toEqual(adas.slice(0, 20).map(p => toPayinView(p)));
    const second = await listPayins.execute({ cursor: first.nextCursor }, userOf(ada.id));
    expect(second).toEqual({ items: adas.slice(20).map(p => toPayinView(p)) });
  });

  test('a user cannot move to the pay-ins of somebody else with a cursor of theirs', async () => {
    const { ada, zoes, listPayins } = await setUp();
    const zoe = userOf(zoes[0]!.payerId);
    const { nextCursor: cursor } = await listPayins.execute({ limit: 1 }, zoe);
    const { items } = await listPayins.execute({ cursor }, userOf(ada.id));
    expect(new Set(items.map(p => p.payerId))).toEqual(new Set([ada.id]));
  });

  test('an admin pays nothing: its own list is empty', async () => {
    expect(await (await setUp()).listPayins.execute({}, ADMIN)).toEqual({ items: [] });
  });

  test('the list of the admins has everything, each pay-in with its payer', async () => {
    const { ada, adas, listAll } = await setUp();
    const { items } = await listAll.execute({ limit: 100 });
    expect(items).toHaveLength(50);
    for (const { payin, payer } of items) expect(payer.id).toBe(payin.payerId);
    const [first] = (await listAll.execute({ payerId: ada.id, limit: 1 })).items;
    expect(first).toEqual({ payin: toPayinView(adas[0]!), payer: toPayerView(ada) });
  });

  test('a filter on refunds finds nothing when there are none', async () => {
    const { listAll } = await setUp();
    expect(await listAll.execute({ refundStatus: 'SUCCEEDED' })).toEqual({ items: [] });
  });

  test('one pay-in: with its payer and its refunds; unknown or malformed: NOT_FOUND', async () => {
    const { ada, adas, details } = await setUp();
    const expected = { payin: toPayinView(adas[3]!), payer: toPayerView(ada), refunds: [] };
    expect(await details.execute(adas[3]!.id)).toEqual(expected);
    for (const id of ['pay_unknown00000', 'x', adas[3]!.providerPayinId]) {
      await expect(details.execute(id)).rejects.toMatchObject({ code: 'NOT_FOUND', message: 'Pay-in not found' });
    }
  });

  for (const [what, cursor] of [
    ['cut', encoded('1700000000000.pay_0123456789')],
    ['of the other list', encoded('1700000000000.usr_0123456789ab')],
    ['without a date', encoded('.pay_0123456789ab')],
    ['with a date that is too long', encoded('17000000000000.pay_0123456789ab')],
    ['followed by something', encoded('1700000000000.pay_0123456789ab ')],
    ['preceded by something', encoded('x1700000000000.pay_0123456789ab')],
    [
      'with a last letter that changes nothing once decoded',
      `${encoded('170000000000.pay_0123456789ab').slice(0, -1)}J`,
    ],
    ['invented', 'b3BhcXVl'],
    ['empty', ''],
  ] as const) {
    test(`a cursor ${what}: VALIDATION_ERROR, the cursor is not repeated`, async () => {
      const { ada, listPayins, listAll } = await setUp();
      const refusal = { code: 'VALIDATION_ERROR', message: 'cursor is not the nextCursor of a page of this list' };
      await expect(listPayins.execute({ cursor }, userOf(ada.id))).rejects.toMatchObject(refusal);
      await expect(listAll.execute({ cursor })).rejects.toMatchObject(refusal);
    });
  }

  test('payers: a cursor of the pay-ins is refused', async () => {
    const { listPayers, listAll } = await setUp();
    const { nextCursor: cursor } = await listAll.execute({ limit: 1 });
    await expect(listPayers.execute({ cursor })).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
  });
});
