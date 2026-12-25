export interface Payer {
  readonly id: string;
  readonly firstName: string;
  readonly lastName: string;
  readonly email: string;
  /** ISO 8601. */
  readonly createdAt: string;
}
