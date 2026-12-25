import { SessionPaymentAttempts } from './session-payment-attempts';

const attempt = { payerId: 'usr_000000000001', amountInCents: 2500, key: 'a-key' };

describe('SessionPaymentAttempts', () => {
  beforeEach(() => sessionStorage.clear());
  afterEach(() => vi.restoreAllMocks());

  it('is found again by another page of the tab, until it is cleared', () => {
    new SessionPaymentAttempts().save(attempt);
    expect(new SessionPaymentAttempts().read()).toEqual(attempt);
    new SessionPaymentAttempts().clear();
    expect(new SessionPaymentAttempts().read()).toBeUndefined();
  });

  it('works for the page when the browser refuses the storage', () => {
    for (const method of ['getItem', 'setItem', 'removeItem'] as const) {
      vi.spyOn(Storage.prototype, method).mockImplementation(() => {
        throw new DOMException('refused', 'SecurityError');
      });
    }
    const attempts = new SessionPaymentAttempts();
    attempts.save(attempt);
    expect(attempts.read()).toEqual(attempt);
    attempts.clear();
    expect(attempts.read()).toBeUndefined();
  });
});
