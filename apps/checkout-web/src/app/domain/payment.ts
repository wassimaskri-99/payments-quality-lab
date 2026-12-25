/** Card payment as the pages need it. SUCCEEDED and FAILED are final. */
export interface Payment {
  readonly id: string;
  readonly payerId: string;
  readonly amountInCents: number;
  /** The form only asks for euros, the API also knows the others. */
  readonly currency: 'EUR' | 'USD' | 'GBP';
  readonly status: 'CREATED' | 'SUCCEEDED' | 'FAILED';
  /** Why it failed: ResultCode of Mangopay. */
  readonly failureCode?: string | undefined;
  /** Page of Mangopay where the card is asked. */
  readonly redirectUrl: string;
}

export const isSettled = ({ status }: Payment): boolean => status !== 'CREATED';
