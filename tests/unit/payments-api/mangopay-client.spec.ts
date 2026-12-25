import { test, expect } from '@playwright/test';
import { ProviderFailure } from '@payments-api/application/ports/payment-provider';
import { MangopayClient, type MangopayRequest } from '@payments-api/infrastructure/mangopay/mangopay-client';
import { type ScriptedAnswer, startScriptedMangopay } from '@support/scripted-mangopay';
import { context, fixedClock } from './fakes';

const NOW = '2026-12-25T10:00:00.000Z';
const CREATED: ScriptedAnswer = { body: '{"Id":"user_m_1"}' };
const creation: MangopayRequest = {
  method: 'POST',
  path: '/sca/users/natural',
  body: { FirstName: 'Ada' },
  idempotencyKey: 'key-0123456789abcdef',
  ctx: context(),
};

interface Options {
  readonly tokens?: ScriptedAnswer[];
  readonly timeoutMs?: number;
}

/** A client of a Mangopay that follows the script; the waits are recorded, never lived. */
async function clientOf(script: ScriptedAnswer[], options: Options = {}) {
  const mangopay = await startScriptedMangopay(script, options.tokens);
  const waits: number[] = [];
  const client = new MangopayClient(
    { baseUrl: mangopay.url, clientId: 'c', apiKey: 'k', timeoutMs: 2000, maxAttempts: 3, backoffMs: 100, ...options },
    { clock: fixedClock(NOW), sleep: async ms => void waits.push(ms) },
  );
  return { client, waits, mangopay };
}

/** Sends one creation. */
async function sendTo(script: ScriptedAnswer[], options?: Options) {
  const { client, waits, mangopay } = await clientOf(script, options);
  const outcome = await client.send(creation).catch((error: unknown) => error);
  await mangopay.stop();
  return { outcome, waits, calls: mangopay.calls, tokenCalls: mangopay.tokenCalls };
}

const failure = (kind: string, attempts: number, status?: number) => ({ kind, attempts, status });
const failureIn = (outcome: unknown) => {
  if (!(outcome instanceof ProviderFailure)) throw new Error(`Expected a ProviderFailure, got ${String(outcome)}`);
  return failure(outcome.kind, outcome.attempts, outcome.status);
};

test.describe('MangopayClient: a 200 that cannot be read (unit)', () => {
  for (const [label, answer] of [
    ['invalid JSON', { body: '{"Id":"user_m_1", "Email":"ada@example.com' }],
    ['an HTML page', { body: '<html>maintenance</html>' }],
    ['an empty body', {}],
    ['a body cut by the network', { cutAfterHeaders: true }],
  ] satisfies [string, ScriptedAnswer][]) {
    test(`${label}: every attempt used, then UNAVAILABLE without the text received`, async () => {
      const { outcome, calls } = await sendTo([answer]);
      expect(failureIn(outcome)).toEqual(failure('UNAVAILABLE', 3));
      expect((outcome as Error).message).not.toMatch(/ada|html/i);
      expect(calls).toHaveLength(3);
    });
  }

  test('a body that never ends is a TIMEOUT', async () => {
    const { outcome } = await sendTo([{ stalled: true }], { timeoutMs: 100 });
    expect(failureIn(outcome)).toEqual(failure('TIMEOUT', 3));
  });

  test('the creation was done: the retry gets 409 and its original answer', async () => {
    const original = JSON.stringify({ StatusCode: '200', Resource: { Id: 'user_m_1' } });
    const { outcome, calls } = await sendTo([{ body: '{"Id"' }, { status: 409 }, { body: original }]);
    expect(outcome).toEqual({ body: { Id: 'user_m_1' }, attempts: 2 });
    expect(calls.map(c => `${c.method} ${c.path}`)).toEqual([
      'POST /v2.01/c/sca/users/natural',
      'POST /v2.01/c/sca/users/natural',
      `GET /v2.01/c/responses/${creation.idempotencyKey}`,
    ]);
  });

  for (const body of ['not json', '{}', 'null', '{"access_token":"","expires_in":60}', '{"access_token":"t"}']) {
    test(`a token answer ${body}: UNAVAILABLE, and Mangopay is not called without a token`, async () => {
      const { outcome, calls } = await sendTo([CREATED], { tokens: [{ body }] });
      expect(failureIn(outcome).kind).toBe('UNAVAILABLE');
      expect(calls).toHaveLength(0);
    });
  }
});

test.describe('MangopayClient: the token is refused (unit)', () => {
  const tokensUsed = (calls: readonly { authorization: string }[]) => calls.map(c => c.authorization);

  test('one 401: one new token, and the call is replayed with it, at once', async () => {
    const { outcome, waits, calls, tokenCalls } = await sendTo([{ status: 401 }, CREATED]);
    expect(outcome).toEqual({ body: { Id: 'user_m_1' }, attempts: 2 });
    expect(tokensUsed(calls)).toEqual(['Bearer token-1', 'Bearer token-2']);
    expect(tokenCalls).toHaveLength(2);
    expect(waits).toEqual([]);
  });

  test('a second 401 is a refusal: no third token, no third call', async () => {
    const { outcome, calls, tokenCalls } = await sendTo([{ status: 401 }]);
    expect(failureIn(outcome)).toEqual(failure('REJECTED', 2, 401));
    expect(calls).toHaveLength(2);
    expect(tokenCalls).toHaveLength(2);
  });

  test('the calls before and after the new token are all counted', async () => {
    const recovered = await sendTo([{ status: 503 }, { status: 401 }, { status: 503 }, CREATED]);
    expect(recovered.outcome).toMatchObject({ attempts: 4 });
    const failed = await sendTo([{ status: 401 }, { status: 503 }]);
    expect(failureIn(failed.outcome)).toEqual(failure('UNAVAILABLE', 4, 503));
  });

  test('no new token to be had: its failure is the result, the call is not replayed', async () => {
    const firstToken = { body: '{"access_token":"token-1","expires_in":3600}' };
    const { outcome, calls } = await sendTo([{ status: 401 }], { tokens: [firstToken, { status: 503 }] });
    expect(failureIn(outcome)).toEqual(failure('UNAVAILABLE', 4, 503));
    expect(calls).toHaveLength(1);
  });

  test('wrong client id or API key (401 to the token request itself): refused after one request', async () => {
    const { outcome, calls, tokenCalls } = await sendTo([CREATED], { tokens: [{ status: 401 }] });
    expect(failureIn(outcome)).toEqual(failure('REJECTED', 1, 401));
    expect([tokenCalls.length, calls.length]).toEqual([1, 0]);
  });

  test('a call refused after another one has renewed the token uses that token', async () => {
    let release: () => void = () => undefined;
    const renewed = new Promise<void>(resolve => (release = resolve));
    const { client, mangopay } = await clientOf([CREATED, { status: 401 }, { status: 401, after: renewed }, CREATED]);
    await client.send(creation);
    const both = [client.send(creation), client.send(creation)];
    await Promise.race(both);
    release();
    await Promise.all(both);
    await mangopay.stop();
    expect(mangopay.tokenCalls).toHaveLength(2);
    expect(tokensUsed(mangopay.calls).slice(3)).toEqual(['Bearer token-2', 'Bearer token-2']);
  });

  test('the original answer cannot be read with this token: UNAVAILABLE, the client sends the same key again', async () => {
    const { outcome } = await sendTo([{ status: 409 }, { status: 401 }]);
    expect(failureIn(outcome)).toEqual(failure('UNAVAILABLE', 1));
  });
});
