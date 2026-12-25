import { type APIRequestContext, expect } from '@playwright/test';
import { newKey } from './keys';

export interface PayinBody {
  readonly id: string;
  readonly status: string;
  readonly providerPayinId: string;
  readonly redirectUrl: string;
  readonly amount: { readonly value: number; readonly currency: string };
}

export async function newPayer(request: APIRequestContext): Promise<string> {
  const data = { firstName: 'Alex', lastName: 'Smith', email: 'alex.smith@example.com' };
  const res = await request.post('/users', { headers: { 'Idempotency-Key': newKey() }, data });
  expect(res.status(), await res.text()).toBe(201);
  return ((await res.json()) as { id: string }).id;
}

export const aPayment = (payerId: string) => ({
  payerId,
  amount: { value: 2500, currency: 'EUR' },
  returnUrl: 'http://localhost:5173/paiements/retour',
});

export const pay = (request: APIRequestContext, data: object, headers: Record<string, string> = {}) =>
  request.post('/payins', { headers: { 'Idempotency-Key': newKey(), ...headers }, data });

/** A pay-in of a new payer, waiting for its result. */
export async function newPayin(request: APIRequestContext, headers = {}): Promise<PayinBody> {
  const res = await pay(request, aPayment(await newPayer(request)), headers);
  expect(res.status(), await res.text()).toBe(201);
  return (await res.json()) as PayinBody;
}
