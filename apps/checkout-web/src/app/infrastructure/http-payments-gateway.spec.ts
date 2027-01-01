import { PaymentsClient } from '@checkout-client/client';
import { ApiCalls } from './api-calls';
import { HttpAccountsGateway } from './http-accounts-gateway';
import { HttpPaymentsGateway } from './http-payments-gateway';

const createdAt = '2026-12-24T20:00:00.000Z';
const draft = { firstName: 'Alex', lastName: 'Smith', email: 'alex.smith@example.com' };
const gateway = new HttpPaymentsGateway(new PaymentsClient('/api'));
const accounts = new HttpAccountsGateway(new PaymentsClient('/api'));
const answerWith = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify(body), { status, headers }));

describe('HttpPaymentsGateway', () => {
  afterEach(() => vi.restoreAllMocks());

  it('sends the details of the account with their key, and keeps the Mangopay id out of the pages', async () => {
    const user = { id: 'usr_0123456789ab', ...draft, providerUserId: 'user_m_1', createdAt };
    const account = { ...draft, password: 'a sentence is easier' };
    const fetch = answerWith(201, user);
    expect(await accounts.createAccount(account, 'a-key')).toEqual({ id: user.id, ...draft, createdAt });
    expect(fetch).toHaveBeenCalledWith(
      '/api/accounts',
      expect.objectContaining({ method: 'POST', body: JSON.stringify(account) }),
    );
    expect(fetch.mock.calls[0]?.[1]?.headers).toMatchObject({ 'Idempotency-Key': 'a-key' });
  });

  it.each([
    [400, 'VALIDATION_ERROR', 'refused'],
    [400, 'IDEMPOTENCY_KEY_REQUIRED', 'refused'],
    [404, 'NOT_FOUND', 'notFound'],
    [409, 'IDEMPOTENCY_REQUEST_IN_PROGRESS', 'busy'],
    [422, 'IDEMPOTENCY_KEY_REUSED', 'keyReused'],
    [422, 'PAYER_NOT_FOUND', 'notFound'],
    [401, 'UNAUTHENTICATED', 'signedOut'],
    [401, 'INVALID_CREDENTIALS', 'wrongCredentials'],
    [403, 'FORBIDDEN', 'forbidden'],
    [409, 'EMAIL_ALREADY_USED', 'emailTaken'],
    [409, 'PAYIN_NOT_REFUNDABLE', 'notRefundable'],
    [422, 'REFUND_EXCEEDS_PAYIN', 'aboveLeft'],
    [429, 'TOO_MANY_ATTEMPTS', 'tooManyAttempts'],
    [500, 'INTERNAL_ERROR', 'unavailable'],
    [502, 'PROVIDER_REJECTED', 'refused'],
    [502, 'PROVIDER_UNAVAILABLE', 'unavailable'],
    [503, 'STORAGE_UNAVAILABLE', 'unavailable'],
    [504, 'PROVIDER_TIMEOUT', 'unavailable'],
  ])('%i %s is "%s"', async (status, code, kind) => {
    answerWith(status, { code, message: 'x' });
    await expect(gateway.find('usr_0123456789ab')).rejects.toMatchObject({ kind });
  });

  it('starts a payment in cents of euro, and reads it back with the reason of its failure', async () => {
    const returnUrl = 'https://shop.example.com/paiements/retour';
    const dates = { createdAt, updatedAt: '2026-12-24T20:01:00.000Z' };
    const order = { payerId: 'usr_0123456789ab', amount: { value: 2500, currency: 'EUR' }, returnUrl };
    const payin = {
      ...order,
      id: 'pay_0123456789ab',
      status: 'CREATED',
      redirectUrl: 'https://pay.example.com/1',
      ...dates,
    };
    const { id, payerId, redirectUrl } = payin;
    const euros = { amountInCents: 2500, currency: 'EUR' };
    const state = { status: 'CREATED', failureCode: undefined, refundedInCents: 0, ...dates };
    const payment = { id, payerId, ...euros, ...state, redirectUrl };
    const fetch = answerWith(201, { ...payin, providerPayinId: 'payin_m_1' });
    expect(await gateway.startPayment({ payerId, amountInCents: 2500, returnUrl }, 'a-key')).toEqual(payment);
    const sent = fetch.mock.calls[0];
    expect([sent?.[0], JSON.parse(String(sent?.[1]?.body))]).toEqual(['/api/payins', order]);

    answerWith(200, { ...payin, status: 'FAILED', failureCode: '101101' });
    expect(await gateway.findPayment(id)).toEqual({ ...payment, status: 'FAILED', failureCode: '101101' });

    answerWith(200, { ...payin, amount: { value: 2500, currency: 'GBP' } });
    expect(await gateway.findPayment(id)).toMatchObject({ amountInCents: 2500, currency: 'GBP' });
  });

  it('keeps the reference of the request and the time to wait', async () => {
    const headers = { 'X-Request-Id': 'the-id', 'Retry-After': '7' };
    answerWith(409, { code: 'IDEMPOTENCY_REQUEST_IN_PROGRESS', message: 'x' }, headers);
    const details = { reference: 'the-id', retryAfterSeconds: 7 };
    await expect(accounts.createAccount({ ...draft, password: 'a sentence is easier' }, 'a-key')).rejects.toMatchObject(
      { details },
    );
  });

  it('an answer that is not JSON, from a proxy, is "unavailable"', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('<html>Bad gateway</html>', { status: 502 }));
    await expect(gateway.find('usr_0123456789ab')).rejects.toMatchObject({ kind: 'unavailable' });
  });

  it('a success that cannot be read is "unavailable": the payer may exist, so the same request must be sent again', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('', { status: 201 }));
    await expect(accounts.createAccount({ ...draft, password: 'a sentence is easier' }, 'a-key')).rejects.toMatchObject(
      { kind: 'unavailable' },
    );
  });

  it('no answer at all is "unreachable"', async () => {
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('Failed to fetch'));
    await expect(gateway.find('usr_0123456789ab')).rejects.toMatchObject({ kind: 'unreachable' });
  });

  it('an answer that takes too long is "unreachable": the payment may exist, so its key must be kept', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(
      (_, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(init.signal?.reason as Error));
        }),
    );
    const impatient = new HttpPaymentsGateway(new PaymentsClient('/api', 1));
    const order = { payerId: 'usr_0123456789ab', amountInCents: 2500, returnUrl: 'https://shop.example.com' };
    await expect(impatient.startPayment(order, 'a-key')).rejects.toMatchObject({ kind: 'unreachable' });
  });

  it('lists the payments page after page, with what was given back', async () => {
    const amount = { value: 2500, currency: 'EUR' };
    const payin = { id: 'pay_1', amount, status: 'SUCCEEDED', refundedAmount: { value: 1000, currency: 'EUR' } };
    const fetch = answerWith(200, { items: [payin], nextCursor: 'b3Bh' });
    expect(await gateway.listPayments(undefined)).toMatchObject({ items: [{ refundedInCents: 1000 }], next: 'b3Bh' });
    answerWith(200, { items: [] });
    expect(await gateway.listPayments('FAILED', 'b3Bh')).toEqual({ items: [], next: undefined });
    expect(fetch.mock.calls.map(([url]) => url)).toEqual(['/api/payins', '/api/payins?status=FAILED&cursor=b3Bh']);
  });

  it('sends both passwords once, in the body only, and a session that is over is told', async () => {
    const over = vi.fn();
    const signedIn = new HttpAccountsGateway(new PaymentsClient('/api'), new ApiCalls(over));
    const change = { current: 'a sentence is easier', next: 'another sentence to remember' };
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 204 }));
    await signedIn.changePassword(change);
    const [url, init] = fetch.mock.calls[0] ?? [];
    expect([url, init?.method, init?.body]).toEqual([
      '/api/account/password',
      'PUT',
      JSON.stringify({ currentPassword: change.current, newPassword: change.next }),
    ]);
    answerWith(401, { code: 'INVALID_CREDENTIALS', message: 'x' });
    await expect(signedIn.changePassword(change)).rejects.toMatchObject({ kind: 'wrongCredentials' });
    expect(over).not.toHaveBeenCalled();
    answerWith(401, { code: 'UNAUTHENTICATED', message: 'x' });
    await expect(signedIn.changePassword(change)).rejects.toMatchObject({ kind: 'signedOut' });
    expect(over).toHaveBeenCalledOnce();
  });

  it('a session that is over is told once, whatever the call; another error is not', async () => {
    const over = vi.fn();
    const watched = new HttpPaymentsGateway(new PaymentsClient('/api'), new ApiCalls(over));
    answerWith(404, { code: 'NOT_FOUND', message: 'x' });
    await expect(watched.find('usr_1')).rejects.toMatchObject({ kind: 'notFound' });
    expect(over).not.toHaveBeenCalled();
    answerWith(401, { code: 'UNAUTHENTICATED', message: 'x' });
    await expect(watched.find('usr_1')).rejects.toMatchObject({ kind: 'signedOut' });
    expect(over).toHaveBeenCalledOnce();
  });
});

describe('HttpAccountsGateway', () => {
  afterEach(() => vi.restoreAllMocks());
  const accountId = 'acc_0123456789ab';
  const expiresAt = createdAt;

  it('signs in: the e-mail and the password are in the body, never in the address', async () => {
    const credentials = { email: draft.email, password: 'a sentence is easier' };
    const user = { role: 'user', accountId, email: draft.email, payerId: 'usr_0123456789ab' };
    const fetch = answerWith(200, { ...user, expiresAt });
    expect(await accounts.signIn(credentials)).toEqual(user);
    expect(fetch).toHaveBeenCalledWith(
      '/api/session',
      expect.objectContaining({ method: 'POST', body: JSON.stringify(credentials) }),
    );
  });

  it('reads the session of an admin, and "nobody" when there is none', async () => {
    const admin = { role: 'admin', accountId, email: 'admin@example.com' };
    answerWith(200, { ...admin, expiresAt });
    expect(await accounts.readSession()).toEqual(admin);
    answerWith(401, { code: 'UNAUTHENTICATED', message: 'x' });
    expect(await accounts.readSession()).toBeUndefined();
    answerWith(503, { code: 'STORAGE_UNAVAILABLE', message: 'x' });
    await expect(accounts.readSession()).rejects.toMatchObject({ kind: 'unavailable' });
  });

  it('a user without a payer is not an answer that can be used', async () => {
    answerWith(200, { role: 'user', accountId, email: draft.email, expiresAt });
    await expect(accounts.readSession()).rejects.toMatchObject({ kind: 'unavailable' });
  });

  it('signs out, an answer without a body', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 204 }));
    await expect(accounts.signOut()).resolves.toBeUndefined();
    expect(fetch).toHaveBeenCalledWith('/api/session', expect.objectContaining({ method: 'DELETE' }));
    answerWith(503, { code: 'STORAGE_UNAVAILABLE', message: 'x' });
    await expect(accounts.signOut()).rejects.toMatchObject({ kind: 'unavailable' });
  });
});
