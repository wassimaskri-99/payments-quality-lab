export interface CreatePayinCommand {
  readonly payerId: string;
  readonly amount: { readonly value: number; readonly currency: string };
  readonly returnUrl: string;
  readonly idempotencyKey: string | undefined;
}

export interface PayinView {
  readonly id: string;
  readonly payerId: string;
  readonly amount: { readonly value: number; readonly currency: string };
  readonly status: string;
  readonly failureCode?: string;
  readonly redirectUrl: string;
  readonly returnUrl: string;
  readonly providerPayinId: string;
  /** Given back so far; absent when nothing was. */
  readonly refundedAmount?: { readonly value: number; readonly currency: string };
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface CreatePayinResult {
  readonly payin: PayinView;
  readonly replayed: boolean;
}
