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

/** Sends one creation to a Mangopay that follows the script; the waits are recorded, never lived. */
async function sendTo(script: ScriptedAnswer[], options: { tokens?: ScriptedAnswer[]; timeoutMs?: number } = {}) {
  const mangopay = await startScriptedMangopay(script, options.tokens);
  const waits: number[] = [];
  const client = new MangopayClient(
    { baseUrl: mangopay.url, clientId: 'c', apiKey: 'k', timeoutMs: 2000, maxAttempts: 3, backoffMs: 100, ...options },
    { clock: fixedClock(NOW), sleep: async ms => void waits.push(ms) },
  );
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
