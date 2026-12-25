import { PaymentsClient } from '@checkout-client/client';
import { HttpPaymentsGateway } from './http-payments-gateway';

const draft = { firstName: 'Alex', lastName: 'Smith', email: 'alex.smith@example.com' };
const gateway = new HttpPaymentsGateway(new PaymentsClient('/api'));
const answerWith = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify(body), { status, headers }));

describe('HttpPaymentsGateway', () => {
  afterEach(() => vi.restoreAllMocks());

  it('sends the details with their key, and keeps the Mangopay id out of the pages', async () => {
    const user = {
      id: 'usr_0123456789ab',
      ...draft,
      providerUserId: 'user_m_1',
      createdAt: '2026-12-24T20:00:00.000Z',
    };
    const fetch = answerWith(201, user);
    expect(await gateway.register(draft, 'a-key')).toEqual({ id: user.id, ...draft });
    expect(fetch).toHaveBeenCalledWith(
      '/api/users',
      expect.objectContaining({ method: 'POST', body: JSON.stringify(draft) }),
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
    const order = { payerId: 'usr_0123456789ab', amount: { value: 2500, currency: 'EUR' }, returnUrl };
    const payin = { ...order, id: 'pay_0123456789ab', status: 'CREATED', redirectUrl: 'https://pay.example.com/1' };
    const { id, payerId, redirectUrl } = payin;
    const euros = { amountInCents: 2500, currency: 'EUR' };
    const payment = { id, payerId, ...euros, status: 'CREATED', failureCode: undefined, redirectUrl };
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
    await expect(gateway.register(draft, 'a-key')).rejects.toMatchObject({ details });
  });

  it('an answer that is not JSON, from a proxy, is "unavailable"', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('<html>Bad gateway</html>', { status: 502 }));
    await expect(gateway.find('usr_0123456789ab')).rejects.toMatchObject({ kind: 'unavailable' });
  });

  it('a success that cannot be read is "unavailable": the payer may exist, so the same request must be sent again', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('', { status: 201 }));
    await expect(gateway.register(draft, 'a-key')).rejects.toMatchObject({ kind: 'unavailable' });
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
});
