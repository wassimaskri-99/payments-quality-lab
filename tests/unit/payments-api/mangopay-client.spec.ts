import { test, expect } from '@playwright/test';
import { ProviderFailure } from '@payments-api/application/ports/payment-provider';
import { MangopayClient, type MangopayRequest } from '@payments-api/infrastructure/mangopay/mangopay-client';
import { type ScriptedAnswer, startScriptedMangopay } from '@support/scripted-mangopay';
import { context, fixedClock, RecordingMetrics } from './fakes';

const NOW = '2026-12-25T10:00:00.000Z';
const CREATED: ScriptedAnswer = { body: '{"Id":"user_m_1"}' };
const creation: MangopayRequest = {
  operation: 'create_payer',
  method: 'POST',
  path: '/sca/users/natural',
  body: { FirstName: 'Ada' },
  idempotencyKey: 'key-0123456789abcdef',
  ctx: context(),
};

interface Options {
  readonly tokens?: ScriptedAnswer[];
  readonly timeoutMs?: number;
  readonly retryAfterMaxMs?: number;
}

/** A client of a Mangopay that follows the script; the waits are recorded, never lived. */
async function clientOf(script: ScriptedAnswer[], options: Options = {}) {
  const mangopay = await startScriptedMangopay(script, options.tokens);
  const waits: number[] = [];
  const metrics = new RecordingMetrics();
  const client = new MangopayClient(
    {
      baseUrl: mangopay.url,
      clientId: 'c',
      apiKey: 'k',
      timeoutMs: options.timeoutMs ?? 2000,
      maxAttempts: 3,
      backoffMs: 100,
      retryAfterMaxMs: options.retryAfterMaxMs ?? 2000,
    },
    { clock: fixedClock(NOW), sleep: async ms => void waits.push(ms), metrics },
  );
  return { client, waits, mangopay, metrics };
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

  for (const status of [400, 401, 403, 404, 408, 409]) {
    test(`${status} to the token request itself: one request, and nothing is said of the call, which was not sent`, async () => {
      const { outcome, calls, tokenCalls } = await sendTo([CREATED], { tokens: [{ status }] });
      expect(failureIn(outcome)).toEqual(failure('UNAVAILABLE', 1)); // no status: a 404 or a 409 would be taken for that of the call
      expect((outcome as Error).message).toBe(`Provider gave no token (${status})`);
      expect([tokenCalls.length, calls.length]).toEqual([1, 0]);
    });

    test(`${status} to the request of the new token, after a 401: UNAVAILABLE too, both requests counted`, async () => {
      const firstToken = { body: '{"access_token":"token-1","expires_in":3600}' };
      const { outcome, calls } = await sendTo([{ status: 401 }, CREATED], { tokens: [firstToken, { status }] });
      expect(failureIn(outcome)).toEqual(failure('UNAVAILABLE', 2));
      expect(calls).toHaveLength(1);
    });
  }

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

  test('calls at the same time without a token: one token asked, shared by all', async () => {
    const { client, mangopay } = await clientOf([CREATED]);
    await Promise.all(Array.from({ length: 10 }, () => client.send(creation)));
    await mangopay.stop();
    expect(mangopay.calls).toHaveLength(10);
    expect(mangopay.tokenCalls).toHaveLength(1);
  });

  test('a token refused to calls at the same time: one new token for all', async () => {
    let refuse: () => void = () => undefined;
    const allReceived = new Promise<void>(resolve => (refuse = resolve));
    const refused = Array.from({ length: 5 }, () => ({ status: 401, after: allReceived }));
    const { client, mangopay } = await clientOf([CREATED, ...refused, CREATED]);
    await client.send(creation);
    const sent = refused.map(() => client.send(creation));
    await expect.poll(() => mangopay.calls.length).toBe(6);
    refuse();
    await Promise.all(sent);
    await mangopay.stop();
    expect(mangopay.tokenCalls).toHaveLength(2);
  });

  test('a token request that fails: every call that waits for it fails, the next call asks again', async () => {
    const token = { body: '{"access_token":"t","expires_in":3600}' };
    const { client, mangopay } = await clientOf([CREATED], { tokens: [{ status: 400 }, token] });
    const waiting = await Promise.allSettled([client.send(creation), client.send(creation)]);
    expect(waiting.map(w => w.status)).toEqual(['rejected', 'rejected']);
    expect(mangopay.tokenCalls).toHaveLength(1);
    await client.send(creation);
    await mangopay.stop();
    expect(mangopay.tokenCalls).toHaveLength(2);
  });

  for (const status of [400, 401, 403, 404, 408, 409]) {
    test(`the original answer cannot be read (${status}): UNAVAILABLE, the client sends the same key again`, async () => {
      const { outcome, calls } = await sendTo([{ status: 409 }, { status }]);
      expect(failureIn(outcome)).toEqual(failure('UNAVAILABLE', 1));
      expect(calls).toHaveLength(2);
    });
  }
});

test.describe('MangopayClient: too many requests (unit)', () => {
  const tooMany = (retryAfter?: string): ScriptedAnswer => ({
    status: 429,
    headers: retryAfter === undefined ? {} : { 'Retry-After': retryAfter },
  });

  for (const [label, retryAfter, waitMs] of [
    ['1 s: waited', '1', 1000],
    ['2 s: waited, the longest wait accepted', '2', 2000],
    ['3 s: cut to 2 s', '3', 2000],
    ['a date in 1 s: waited', 'Fri, 25 Dec 2026 10:00:01 GMT', 1000],
    ['a date in an hour: cut to 2 s', 'Fri, 25 Dec 2026 11:00:00 GMT', 2000],
    ['garbage: our own backoff', 'soon', 100],
    ['no header: our own backoff', undefined, 100],
  ] as const) {
    test(`Retry-After ${label}`, async () => {
      const { outcome, waits } = await sendTo([tooMany(retryAfter), CREATED]);
      expect(outcome).toMatchObject({ attempts: 2 });
      expect(waits).toEqual([waitMs]);
    });
  }

  test('each wait follows the answer just before it', async () => {
    const { outcome, waits } = await sendTo([tooMany('1'), { status: 503 }]);
    expect(waits).toEqual([1000, 200]);
    expect(failureIn(outcome)).toEqual(failure('UNAVAILABLE', 3, 503));
  });

  test('no wait after the last attempt', async () => {
    const { outcome, waits } = await sendTo([tooMany('1')]);
    expect(waits).toEqual([1000, 1000]);
    expect(failureIn(outcome)).toEqual(failure('UNAVAILABLE', 3, 429));
  });

  test('the token request waits too', async () => {
    const { outcome, waits } = await sendTo([CREATED], {
      tokens: [tooMany('1'), { body: '{"access_token":"t","expires_in":3600}' }],
    });
    expect([outcome, waits]).toEqual([{ body: { Id: 'user_m_1' }, attempts: 1 }, [1000]]);
  });

  test('a longest wait of 0 ignores Retry-After', async () => {
    const { waits } = await sendTo([tooMany('1'), CREATED], { retryAfterMaxMs: 0 });
    expect(waits).toEqual([100]);
  });
});

test('every call is counted, the token apart: no answer, a refusal, a success', async () => {
  const { client, mangopay, metrics } = await clientOf([{ status: 503 }, CREATED, { status: 400 }]);
  await client.send(creation);
  await client.send({ ...creation, operation: 'create_payin' }).catch(() => undefined);
  await mangopay.stop();
  expect(metrics.recorded.map(({ name, labels }) => [name, labels])).toEqual(
    [
      { operation: 'token', outcome: 'success' },
      { operation: 'create_payer', outcome: 'retryable_failure' },
      { operation: 'create_payer', outcome: 'success' },
      { operation: 'create_payin', outcome: 'final_failure' },
    ].map(labels => ['provider_attempts_total', labels]),
  );
});
