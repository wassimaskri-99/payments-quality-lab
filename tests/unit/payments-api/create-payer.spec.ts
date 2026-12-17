import { test, expect } from '@playwright/test';
import { ApplicationError } from '../../../services/payments-api/src/application/application-error';
import { CreatePayer } from '../../../services/payments-api/src/application/use-cases/create-payer';
import { GetPayer } from '../../../services/payments-api/src/application/use-cases/get-payer';
import type { Payer } from '../../../services/payments-api/src/domain/payer/payer';
import { DomainError } from '../../../services/payments-api/src/domain/shared/domain-error';
import { InMemoryIdempotencyStore } from '../../../services/payments-api/src/infrastructure/idempotency/in-memory-idempotency-store';
import { InMemoryPayerRepository } from '../../../services/payments-api/src/infrastructure/persistence/in-memory-payer-repository';
import { FakeProvider, failure, fixedClock, sequentialIds } from './fakes';

const KEY = '6f1c2a54-0d7e-4c1b-9b8e-1f2a3b4c5d6e';
const input = { firstName: 'Wassim', lastName: 'Askri', email: 'wassim@example.com' };

function setup() {
  const provider = new FakeProvider();
  const payers = new InMemoryPayerRepository();
  const createPayer = new CreatePayer({
    provider,
    payers,
    idempotency: new InMemoryIdempotencyStore<Payer>(),
    clock: fixedClock(),
    ids: sequentialIds(),
  });
  return { provider, payers, createPayer, getPayer: new GetPayer(payers) };
}

const errorOf = async (p: Promise<unknown>) =>
  (await p.then(
    () => undefined,
    (e: unknown) => e,
  )) as ApplicationError;

test.describe('CreatePayer / GetPayer use cases (unit, fake ports)', () => {
  test('creates the payer at the provider with the key, stores it, returns a view', async () => {
    const { provider, createPayer, getPayer } = setup();
    const { payer, replayed } = await createPayer.execute({ ...input, idempotencyKey: KEY });
    expect(replayed).toBe(false);
    expect(payer).toEqual({
      id: 'usr_000000000001',
      ...input,
      providerUserId: 'user_m_1',
      createdAt: '2026-12-17T15:00:00.000Z',
    });
    expect(provider.calls).toEqual([{ identity: input, key: KEY }]);
    expect(await getPayer.execute(payer.id)).toEqual(payer);
  });

  test('same key + same input replays without calling the provider again', async () => {
    const { provider, createPayer } = setup();
    const first = await createPayer.execute({ ...input, idempotencyKey: KEY });
    const second = await createPayer.execute({ ...input, idempotencyKey: KEY });
    expect(second).toEqual({ payer: first.payer, replayed: true });
    expect(provider.calls).toHaveLength(1);
  });

  test('concurrent calls with the same key reach the provider once', async () => {
    const { provider, createPayer } = setup();
    provider.delayMs = 20;
    const results = await Promise.all([1, 2, 3].map(() => createPayer.execute({ ...input, idempotencyKey: KEY })));
    expect(new Set(results.map(r => r.payer.id)).size).toBe(1);
    expect(provider.calls).toHaveLength(1);
  });

  test('same key + other input is a conflict', async () => {
    const { createPayer } = setup();
    await createPayer.execute({ ...input, idempotencyKey: KEY });
    const err = await errorOf(createPayer.execute({ ...input, firstName: 'Autre', idempotencyKey: KEY }));
    expect(err.code).toBe('IDEMPOTENCY_KEY_REUSED');
  });

  for (const key of [undefined, 'short', 'x'.repeat(65), 'has spaces in it 1234']) {
    test(`refuses idempotency key ${JSON.stringify(key)}`, async () => {
      const { provider, createPayer } = setup();
      expect((await errorOf(createPayer.execute({ ...input, idempotencyKey: key }))).code).toBe(
        'IDEMPOTENCY_KEY_REQUIRED',
      );
      expect(provider.calls).toHaveLength(0);
    });
  }

  test('invalid email is a domain error and the provider is not called', async () => {
    const { provider, createPayer } = setup();
    await expect(createPayer.execute({ ...input, email: 'nope', idempotencyKey: KEY })).rejects.toBeInstanceOf(
      DomainError,
    );
    expect(provider.calls).toHaveLength(0);
  });

  for (const [kind, code] of [
    ['TIMEOUT', 'PROVIDER_TIMEOUT'],
    ['UNAVAILABLE', 'PROVIDER_UNAVAILABLE'],
    ['REJECTED', 'PROVIDER_REJECTED'],
  ] as const) {
    test(`provider ${kind} becomes ${code} with the attempt count, and nothing is stored`, async () => {
      const { provider, payers, createPayer } = setup();
      provider.failWith = failure(kind, 3);
      const err = await errorOf(createPayer.execute({ ...input, idempotencyKey: KEY }));
      expect(err).toBeInstanceOf(ApplicationError);
      expect(err.code).toBe(code);
      expect(err.details).toEqual({ attempts: 3 });
      expect(await payers.findById('usr_000000000001' as never)).toBeUndefined();
    });
  }

  test('after a provider failure the same key can be retried successfully', async () => {
    const { provider, createPayer } = setup();
    provider.failWith = failure('UNAVAILABLE');
    await errorOf(createPayer.execute({ ...input, idempotencyKey: KEY }));
    provider.failWith = undefined;
    expect((await createPayer.execute({ ...input, idempotencyKey: KEY })).replayed).toBe(false);
  });

  test('GetPayer: unknown or malformed id is NOT_FOUND', async () => {
    const { getPayer } = setup();
    expect((await errorOf(getPayer.execute('usr_000000000000'))).code).toBe('NOT_FOUND');
    expect((await errorOf(getPayer.execute('../etc/passwd'))).code).toBe('NOT_FOUND');
  });
});
