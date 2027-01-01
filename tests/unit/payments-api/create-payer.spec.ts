import { test, expect } from '@playwright/test';
import { ApplicationError } from '@payments-api/application/application-error';
import type { IdempotencyStore } from '@payments-api/application/ports/idempotency-store';
import { CreatePayer } from '@payments-api/application/use-cases/create-payer';
import { GetPayer } from '@payments-api/application/use-cases/get-payer';
import type { Actor } from '@payments-api/application/dto/actor';
import { AccountId } from '@payments-api/domain/account/value-objects';
import { PayerId } from '@payments-api/domain/payer/value-objects';
import type { Payer } from '@payments-api/domain/payer/payer';
import { DomainError } from '@payments-api/domain/shared/domain-error';
import { InMemoryPayerRepository } from '@payments-api/infrastructure/persistence/in-memory-payer-repository';
import { FakeProvider, context, failure, fixedClock, inMemoryIdempotency, sequentialIds } from './fakes';

const KEY = '6f1c2a54-0d7e-4c1b-9b8e-1f2a3b4c5d6e';
const input = { firstName: 'Wassim', lastName: 'Askri', email: 'wassim@example.com' };

const ADMIN: Actor = { accountId: AccountId.parse('acc_00000000000a'), role: 'admin' };
const userOf = (payerId: string): Actor => ({
  accountId: AccountId.parse('acc_00000000000b'),
  role: 'user',
  payerId: PayerId.parse(payerId),
});

function setup(idempotency: IdempotencyStore<Payer> = inMemoryIdempotency()) {
  const provider = new FakeProvider();
  const payers = new InMemoryPayerRepository();
  const createPayer = new CreatePayer({
    provider,
    payers,
    idempotency,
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
    const { payer, replayed } = await createPayer.execute({ ...input, idempotencyKey: KEY }, context());
    expect(replayed).toBe(false);
    expect(payer).toEqual({
      id: 'usr_000000000001',
      ...input,
      providerUserId: 'user_m_1',
      createdAt: '2026-12-17T15:00:00.000Z',
    });
    expect(provider.calls).toEqual([{ identity: input, key: KEY, requestId: context().requestId }]);
    expect(await getPayer.execute(payer.id, userOf(payer.id))).toEqual(payer);
    expect(await getPayer.execute(payer.id, ADMIN)).toEqual(payer);
  });

  test('forwards the request id of the caller to the provider', async () => {
    const { provider, createPayer } = setup();
    const requestId = 'e3c1a7f0-58b2-4c9d-8e1f-2a3b4c5d6e7f';
    await createPayer.execute({ ...input, idempotencyKey: KEY }, context(requestId));
    expect(provider.calls.map(c => c.requestId)).toEqual([requestId]);
  });

  test('same key + same input replays without calling the provider again', async () => {
    const { provider, createPayer } = setup();
    const first = await createPayer.execute({ ...input, idempotencyKey: KEY }, context());
    const second = await createPayer.execute({ ...input, idempotencyKey: KEY }, context());
    expect(second).toEqual({ payer: first.payer, replayed: true });
    expect(provider.calls).toHaveLength(1);
  });

  test('concurrent calls with the same key reach the provider once', async () => {
    const { provider, createPayer } = setup();
    provider.delayMs = 20;
    const results = await Promise.all(
      [1, 2, 3].map(() => createPayer.execute({ ...input, idempotencyKey: KEY }, context())),
    );
    expect(new Set(results.map(r => r.payer.id)).size).toBe(1);
    expect(provider.calls).toHaveLength(1);
  });

  test('same key + other input is a conflict', async () => {
    const { createPayer } = setup();
    await createPayer.execute({ ...input, idempotencyKey: KEY }, context());
    const err = await errorOf(createPayer.execute({ ...input, firstName: 'Autre', idempotencyKey: KEY }, context()));
    expect(err.code).toBe('IDEMPOTENCY_KEY_REUSED');
    expect(err.message).toBe('This Idempotency-Key was already used with a different body');
  });

  for (const key of [undefined, 'short', 'x'.repeat(65), 'has spaces in it 1234']) {
    test(`refuses idempotency key ${JSON.stringify(key)}`, async () => {
      const { provider, createPayer } = setup();
      const err = await errorOf(createPayer.execute({ ...input, idempotencyKey: key }, context()));
      expect(err.code).toBe('IDEMPOTENCY_KEY_REQUIRED');
      expect(err.message).toBe('Header Idempotency-Key is required (16-64 chars: letters, digits, - or _)');
      expect(provider.calls).toHaveLength(0);
    });
  }

  for (const field of ['firstName', 'lastName'] as const) {
    test(`blank ${field} is refused with the field name in the message`, async () => {
      const { provider, createPayer } = setup();
      await expect(createPayer.execute({ ...input, [field]: ' ', idempotencyKey: KEY }, context())).rejects.toThrow(
        `${field} must be 1 to 100 characters`,
      );
      expect(provider.calls).toHaveLength(0);
    });
  }

  test('invalid email is a domain error and the provider is not called', async () => {
    const { provider, createPayer } = setup();
    await expect(
      createPayer.execute({ ...input, email: 'nope', idempotencyKey: KEY }, context()),
    ).rejects.toBeInstanceOf(DomainError);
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
      const err = await errorOf(createPayer.execute({ ...input, idempotencyKey: KEY }, context()));
      expect(err).toBeInstanceOf(ApplicationError);
      expect(err.code).toBe(code);
      expect(err.details).toEqual({ attempts: 3 });
      expect(await payers.findById('usr_000000000001' as never)).toBeUndefined();
    });
  }

  test('after a provider failure the same key can be retried successfully', async () => {
    const { provider, createPayer } = setup();
    provider.failWith = failure('UNAVAILABLE');
    await errorOf(createPayer.execute({ ...input, idempotencyKey: KEY }, context()));
    provider.failWith = undefined;
    expect((await createPayer.execute({ ...input, idempotencyKey: KEY }, context())).replayed).toBe(false);
  });

  for (const [retryAfterMs, retryAfterSeconds] of [
    [30_000, 30],
    [1_001, 2], // rounded up: never invites the client back too early
    [0, 1], // at least one second
  ] as const) {
    test(`a key still running after the wait: retry after ${retryAfterSeconds} s (${retryAfterMs} ms left)`, async () => {
      const { createPayer } = setup({ run: () => Promise.resolve({ kind: 'in_progress', retryAfterMs }) });
      const err = await errorOf(createPayer.execute({ ...input, idempotencyKey: KEY }, context()));
      expect(err.code).toBe('IDEMPOTENCY_REQUEST_IN_PROGRESS');
      expect(err.message).toBe('The first request with this Idempotency-Key is still running, retry later');
      expect(err.details).toEqual({ retryAfterSeconds });
    });
  }

  test('a payer already stored for this provider user is returned (retry after a crash)', async () => {
    const { provider, payers, createPayer } = setup();
    const crashed = await createPayer.execute({ ...input, idempotencyKey: KEY }, context());
    provider.calls.length = 0; // Mangopay is idempotent too: the same key gives the same user again
    const retried = await createPayer.execute({ ...input, idempotencyKey: `${KEY}-retry` }, context());
    expect(retried.payer).toEqual(crashed.payer);
    expect(await payers.findById('usr_000000000002' as never)).toBeUndefined();
  });

  test('GetPayer: unknown, malformed, or somebody else: the same NOT_FOUND', async () => {
    const { createPayer, getPayer } = setup();
    const { payer } = await createPayer.execute({ ...input, idempotencyKey: KEY }, context());
    for (const [id, actor] of [
      ['usr_000000000000', ADMIN],
      ['usr_000000000000', userOf('usr_000000000000')], // its payer is not stored
      ['../etc/passwd', ADMIN],
      ['../etc/passwd', userOf(payer.id)],
      [payer.id, userOf('usr_00000000000b')],
    ] as const) {
      const error = await errorOf(getPayer.execute(id, actor));
      expect([error.code, error.message]).toEqual(['NOT_FOUND', 'User not found']);
    }
  });

  test('application and provider errors are named after their class (the label in logs)', () => {
    expect(new ApplicationError('NOT_FOUND', 'm').name).toBe('ApplicationError');
    expect(failure('TIMEOUT').name).toBe('ProviderFailure');
  });
});
