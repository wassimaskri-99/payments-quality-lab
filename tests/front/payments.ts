import { expect, type Page } from '@playwright/test';
import type { Payin, Session } from '@checkout-client/client';
import { randomUUID } from 'node:crypto';
import { payinPath, stub, WIREMOCK } from '../support/wiremock';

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

/** What Mangopay answers to the next refunds of this payment, maybe late. */
export const refundsAnswer = (paid: Paid, { status, afterMs = 0 }: { status: string; afterMs?: number }) =>
  stub({
    priority: 1,
    request: { method: 'POST', urlPathPattern: refundsPath(paid) },
    response: {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
      transformers: ['response-template'],
      body: JSON.stringify({
        Id: `refund_m_${randomUUID()}`,
        Status: status,
        ResultCode: status === 'FAILED' ? '001001' : '000000',
        DebitedFunds: {
          Currency: "{{jsonPath request.body '$.DebitedFunds.Currency'}}",
          Amount: '@amount',
        },
        Fees: { Currency: "{{jsonPath request.body '$.DebitedFunds.Currency'}}", Amount: 0 },
        InitialTransactionId: paid.providerPayinId,
        Nature: 'REFUND',
      }).replace('"@amount"', "{{jsonPath request.body '$.DebitedFunds.Amount'}} "), // the space: "}}}" is something else for WireMock
      fixedDelayMilliseconds: afterMs,
    },
  });

/** Number of refunds that Mangopay was asked for this payment. */
export async function refundCalls(paid: Paid): Promise<number> {
  const res = await fetch(`${WIREMOCK}/__admin/requests/count`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ method: 'POST', urlPathPattern: refundsPath(paid) }),
  });
  return ((await res.json()) as { count: number }).count;
}
