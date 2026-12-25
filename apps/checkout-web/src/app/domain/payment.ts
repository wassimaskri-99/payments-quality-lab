/** The form only asks for euros, the API also knows the others. */
export const CURRENCIES = ['EUR', 'USD', 'GBP'] as const;
export type Currency = (typeof CURRENCIES)[number];

/** Of a payment or of a refund. SUCCEEDED and FAILED are final; CREATED = nobody knows the result yet. */
export const STATUSES = ['CREATED', 'SUCCEEDED', 'FAILED'] as const;
export type Status = (typeof STATUSES)[number];

/** Card payment as the pages need it. */
export interface Payment {
  readonly id: string;
  readonly payerId: string;
  readonly amountInCents: number;
  readonly currency: Currency;
  readonly status: Status;
  /** Why it failed: ResultCode of Mangopay. */
  readonly failureCode?: string | undefined;
  /** Page of Mangopay where the card is asked. */
  readonly redirectUrl: string;
  /** What was given back so far, 0 when nothing was. */
  readonly refundedInCents: number;
  /** ISO 8601. The second one is the date of the result, and a refund does not move it. */
  readonly createdAt: string;
  readonly updatedAt: string;
}

export const isSettled = ({ status }: Payment): boolean => status !== 'CREATED';
