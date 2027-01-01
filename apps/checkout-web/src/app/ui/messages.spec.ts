import { PaymentsFailure } from '../application/payments-gateway';
import { type Attempt, failureNotice } from './messages';

const noticeOf = (attempt: Attempt, kind: PaymentsFailure['kind'], retryAfterSeconds?: number) =>
  failureNotice(new PaymentsFailure(kind, { retryAfterSeconds }), attempt);

describe('failureNotice', () => {
  it.each([
    [1, '1 seconde'],
    [89, '89 secondes'],
    [90, '2 minutes'],
    [900, '15 minutes'],
    [undefined, '60 secondes'],
  ])('too many attempts, %s seconds left: wait %s', (seconds, told) => {
    expect(noticeOf('signIn', 'tooManyAttempts', seconds).text).toContain(`Attendez ${told} avant`);
  });

  it('a wrong e-mail or a wrong password: the same sentence, which does not say which', () => {
    expect(noticeOf('signIn', 'wrongCredentials').text).toBe("L'adresse e-mail ou le mot de passe est incorrect.");
  });

  it.each([
    ['signUp', 'Rien ne sera créé en double.'],
    ['pay', 'Vous ne serez pas débité deux fois.'],
    ['refund', 'Le remboursement ne sera pas fait deux fois.'],
  ] as const)('%s without an answer: can be tried again, and says what will not happen', (attempt, promise) => {
    for (const kind of ['unreachable', 'unavailable', 'busy'] as const)
      expect(noticeOf(attempt, kind)).toMatchObject({ canRetry: true, text: expect.stringContaining(promise) });
  });

  it('a read promises nothing about duplicates', () => {
    expect(noticeOf('load', 'unreachable').text).not.toContain('deux fois');
  });

  it('a number that nothing can have is told as not found', () => {
    expect(noticeOf('findPayment', 'refused')).toEqual(noticeOf('findPayment', 'notFound'));
    expect(noticeOf('findPayer', 'refused').title).toBe('Payeur introuvable');
  });
});
