/** Card payment as the pages need it. SUCCEEDED and FAILED are final. */
export interface Payment {
  readonly id: string;
  readonly payerId: string;
  readonly amountInCents: number;
  readonly status: 'CREATED' | 'SUCCEEDED' | 'FAILED';
  /** Why it failed: ResultCode of Mangopay. */
  readonly failureCode?: string | undefined;
  /** Page of Mangopay where the card is asked. */
  readonly redirectUrl: string;
}

export const isSettled = ({ status }: Payment): boolean => status !== 'CREATED';
