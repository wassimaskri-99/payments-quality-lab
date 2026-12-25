/** A refund an admin has confirmed, and whose answer has not come yet. */
export interface RefundIntention {
  readonly paymentId: string;
  readonly amountInCents: number;
  readonly key: string;
}

/** Port: where they are kept, so that a page reloaded after a lost answer sends the same key. */
export interface RefundIntentions {
  read(): readonly RefundIntention[];
  write(intentions: readonly RefundIntention[]): void;
}
