/** The payment this person has begun, until its result is known. */
export interface PaymentAttempt {
  readonly payerId: string;
  readonly amountInCents: number;
  readonly key: string;
  /** Known once the API has answered. */
  readonly paymentId?: string;
}

/** Port: where the attempt is kept while the person is on the page of Mangopay. */
export interface PaymentAttempts {
  read(): PaymentAttempt | undefined;
  save(attempt: PaymentAttempt): void;
  clear(): void;
}
