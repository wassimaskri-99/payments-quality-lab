/** A payment this person has begun, until its result is known. */
export interface PaymentAttempt {
  readonly payerId: string;
  readonly amountInCents: number;
  readonly key: string;
  /** Known once the API has answered. */
  readonly paymentId?: string;
}

/** Oldest first; at most one for each payer and amount. */
export type Attempts = readonly PaymentAttempt[];

/** Port: where the attempts are kept while the person is on the page of Mangopay. */
export interface PaymentAttempts {
  read(): Attempts;
  write(attempts: Attempts): void;
}

/** The older ones are forgotten: nobody leaves more payments open in one tab. */
const MAX_ATTEMPTS = 10;

type Order = Pick<PaymentAttempt, 'payerId' | 'amountInCents'>;

export const attemptFor = (attempts: Attempts, { payerId, amountInCents }: Order): PaymentAttempt | undefined =>
  attempts.find(kept => kept.payerId === payerId && kept.amountInCents === amountInCents);

export const without = (attempts: Attempts, { key }: Pick<PaymentAttempt, 'key'>): Attempts =>
  attempts.filter(kept => kept.key !== key);

/** The attempt becomes the latest one, in the place of any other for the same payer and amount. */
export const withLatest = (attempts: Attempts, attempt: PaymentAttempt): Attempts =>
  [...attempts.filter(kept => kept !== attemptFor(attempts, attempt)), attempt].slice(-MAX_ATTEMPTS);

/** The API has answered, maybe late: the attempt keeps its rank, and never replaces another one begun since. */
export function withAnswer(attempts: Attempts, answered: PaymentAttempt): Attempts {
  const current = attemptFor(attempts, answered);
  if (!current) return withLatest(attempts, answered);
  return current.key === answered.key ? attempts.map(kept => (kept === current ? answered : kept)) : attempts;
}
