import { SessionPaymentAttempts } from './session-payment-attempts';

const attempt = { payerId: 'usr_000000000001', amountInCents: 2500, key: 'a-key' };
const paid = { ...attempt, amountInCents: 3000, key: 'b-key', paymentId: 'pay_000000000001' };

describe('SessionPaymentAttempts', () => {
  beforeEach(() => sessionStorage.clear());
  afterEach(() => vi.restoreAllMocks());

  it('are found again by another page of the tab, in their order, until they are removed', () => {
    expect(new SessionPaymentAttempts().read()).toEqual([]);
    new SessionPaymentAttempts().write([paid, attempt]);
    expect(new SessionPaymentAttempts().read()).toEqual([paid, attempt]);
    new SessionPaymentAttempts().write([]);
    expect(new SessionPaymentAttempts().read()).toEqual([]);
  });

  it('a page shown again as it was left sees what the other pages have changed since', () => {
    const leftPage = new SessionPaymentAttempts();
    leftPage.write([paid]);
    new SessionPaymentAttempts().write([]);
    expect(leftPage.read()).toEqual([]);
  });

  it('a full storage does not bring back older attempts', () => {
    const attempts = new SessionPaymentAttempts();
    attempts.write([attempt]);
    const full = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError');
    });
    attempts.write([attempt, paid]);
    expect(attempts.read()).toEqual([attempt, paid]);
    full.mockRestore();
    attempts.write([paid]);
    expect(new SessionPaymentAttempts().read()).toEqual([paid]);
  });

  it('works for the page when the storage can be read but is full', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError');
    });
    const attempts = new SessionPaymentAttempts();
    attempts.write([attempt]);
    expect(attempts.read()).toEqual([attempt]);
  });

  it.each(['null', '{}', '"x"', '[]', '{not json', JSON.stringify(attempt)])(
    'ignores a damaged value, or the single attempt of the older format: %s',
    stored => {
      sessionStorage.setItem('payment-attempt', stored);
      expect(new SessionPaymentAttempts().read()).toEqual([]);
    },
  );

  it.each([
    ['null', null],
    ['with an amount as text', { ...attempt, amountInCents: '2500' }],
    ['without a key', { payerId: attempt.payerId, amountInCents: 2500 }],
    ['with an id that is not a text', { ...attempt, paymentId: null }],
  ])('ignores a stored attempt %s, and keeps the others', (_, stored) => {
    sessionStorage.setItem('payment-attempt', JSON.stringify([stored, paid]));
    expect(new SessionPaymentAttempts().read()).toEqual([paid]);
  });

  it('works for the page when the browser refuses the storage', () => {
    for (const method of ['getItem', 'setItem', 'removeItem'] as const) {
      vi.spyOn(Storage.prototype, method).mockImplementation(() => {
        throw new DOMException('refused', 'SecurityError');
      });
    }
    const attempts = new SessionPaymentAttempts();
    expect(attempts.read()).toEqual([]);
    attempts.write([attempt]);
    expect(attempts.read()).toEqual([attempt]);
    attempts.write([]);
    expect(attempts.read()).toEqual([]);
  });
});
