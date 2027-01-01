import { expect, type Page } from '@playwright/test';
import type { Payin, Session } from '@checkout-client/client';
import { randomUUID } from 'node:crypto';
import { LANE } from '../support/ports';
import { payinPath, PRISM, stub, WIREMOCK } from '../support/wiremock';

interface Asked {
  readonly cents: number;
  readonly currency?: 'EUR' | 'USD' | 'GBP';
  /** What the person does on the page of Mangopay; undefined = nothing, the payment stays without a result. */
  readonly choice?: 'pay' | 'decline' | undefined;
}
/** The contract gives it, the front-end has no use for it. */
export type Paid = Payin & { readonly providerPayinId: string };

const read = async (page: Page, id: string) => (await (await page.request.get(`/api/payins/${id}`)).json()) as Paid;

/** A payment of the person signed in on this page, made without the screens: they are tested in payment.spec.ts. */
export async function aPayment(page: Page, { cents, currency = 'EUR', choice }: Asked): Promise<Paid> {
  const { payerId } = (await (await page.request.get('/api/session')).json()) as Session;
  const { origin } = new URL(page.url());
  const data = { payerId, amount: { value: cents, currency }, returnUrl: `${origin}/espace/paiements/retour` };
  const created = await page.request.post('/api/payins', { headers: { 'Idempotency-Key': randomUUID() }, data });
  expect(created.status()).toBe(201);
  const payin = (await created.json()) as Paid;
  if (!choice) return payin;
  expect((await page.request.post(`${payin.redirectUrl}/${choice}`, { maxRedirects: 0 })).status()).toBe(303);
  await expect.poll(async () => (await read(page, payin.id)).status).not.toBe('CREATED'); // Mangopay notifies the API
  return read(page, payin.id);
}

const refundsPath = ({ providerPayinId }: Paid) => `${payinPath(providerPayinId)}/refunds`;

const jsonBody = (body: object) => ({ status: 200, headers: { 'Content-Type': 'application/json' }, jsonBody: body });

/** The mock of Mangopay gives the money back at once; this makes its answer late. */
export const slowRefunds = (paid: Paid, afterMs: number) =>
  stub({
    priority: 1,
    request: { method: 'POST', urlPathPattern: refundsPath(paid) },
    response: { proxyBaseUrl: PRISM, fixedDelayMilliseconds: afterMs },
  });

/**
 * Mangopay takes the only refund of this payment without giving the money back: `CREATED` = no result yet, `FAILED` = refused.
 * Gives what makes the result come later: Mangopay then says it when asked, and notifies the API.
 */
export async function refundAnswers(paid: Paid, cents: number, status: 'CREATED' | 'FAILED') {
  const Id = `refund_m_${randomUUID()}`;
  const funds = (Amount: number) => ({ Currency: paid.amount.currency, Amount });
  const refund = (Status: string, ResultCode: string) => ({
    ...{ Id, Status, ResultCode, DebitedFunds: funds(cents), Fees: funds(0) },
    ...{ InitialTransactionId: paid.providerPayinId, Nature: 'REFUND' },
  });
  await stub({
    priority: 1,
    request: { method: 'POST', urlPathPattern: refundsPath(paid) },
    response: jsonBody(refund(status, status === 'FAILED' ? '001001' : '000000')),
  });
  return async () => {
    const request = { method: 'GET', urlPathPattern: `/v2.01/[^/]+/refunds/${Id}` };
    await stub({ priority: 1, request, response: jsonBody(refund('SUCCEEDED', '000000')) });
    const query = `EventType=PAYIN_REFUND_SUCCEEDED&RessourceId=${Id}&Date=${Math.floor(Date.now() / 1000)}`;
    expect((await fetch(`http://127.0.0.1:${LANE.api}/hooks/mangopay?${query}`)).status).toBe(200);
  };
}

/** Number of refunds that Mangopay was asked for this payment. */
export async function refundCalls(paid: Paid): Promise<number> {
  const res = await fetch(`${WIREMOCK}/__admin/requests/count`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ method: 'POST', urlPathPattern: refundsPath(paid) }),
  });
  return ((await res.json()) as { count: number }).count;
}
