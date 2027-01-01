export interface CreateRefundCommand {
  readonly payinId: string;
  readonly amount: { readonly value: number; readonly currency: string };
  readonly idempotencyKey: string | undefined;
  /** The admin who asks. */
  readonly requestedBy: { readonly accountId: string; readonly email: string };
}

export interface RefundView {
  readonly id: string;
  readonly payinId: string;
  readonly amount: { readonly value: number; readonly currency: string };
  readonly status: string;
  readonly failureCode?: string;
  readonly providerRefundId?: string;
  readonly requestedBy: { readonly accountId: string; readonly email: string };
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface CreateRefundResult {
  readonly refund: RefundView;
  readonly replayed: boolean;
}
