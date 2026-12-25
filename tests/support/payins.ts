import { type APIRequestContext, expect } from '@playwright/test';
import { newKey } from './keys';
import { asNewUser, type SignedInUser } from './sessions';

export interface PayinBody {
  readonly id: string;
  readonly status: string;
  readonly providerPayinId: string;
  readonly redirectUrl: string;
  readonly amount: { readonly value: number; readonly currency: string };
}

export const aPayment = (payerId: string) => ({
  payerId,
  amount: { value: 2500, currency: 'EUR' },
  returnUrl: 'http://localhost:5173/paiements/retour',
});

/** `headers`: the ones of the payer (`asNewUser`), and more when needed. */
export const pay = (request: APIRequestContext, data: object, headers: Record<string, string>) =>
  request.post('/payins', { headers: { 'Idempotency-Key': newKey(), ...headers }, data });

/** A pay-in of a new payer, waiting for its result, and the headers of this payer. */
export async function newPayin(
  request: APIRequestContext,
  headers: Record<string, string> = {},
): Promise<{ readonly payin: PayinBody; readonly owner: SignedInUser }> {
  const owner = await asNewUser(request);
  const res = await pay(request, aPayment(owner.payerId), { ...owner.headers, ...headers });
  expect(res.status(), await res.text()).toBe(201);
  return { payin: (await res.json()) as PayinBody, owner };
}
