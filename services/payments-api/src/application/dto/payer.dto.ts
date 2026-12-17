// Plain data crossing the application boundary (no domain types leak out, no HTTP types leak in).
export interface CreatePayerCommand {
  readonly firstName: string;
  readonly lastName: string;
  readonly email: string;
  readonly idempotencyKey: string | undefined;
}

export interface PayerView {
  readonly id: string;
  readonly firstName: string;
  readonly lastName: string;
  readonly email: string;
  readonly providerUserId: string;
  readonly createdAt: string;
}

export interface CreatePayerResult {
  readonly payer: PayerView;
  readonly replayed: boolean;
}
