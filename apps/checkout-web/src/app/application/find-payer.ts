import type { Payer } from '../domain/payer';
import { PaymentsFailure, type PaymentsGateway } from './payments-gateway';

export type PayerLookup =
  { readonly kind: 'found'; readonly payer: Payer } | { readonly kind: 'failed'; readonly failure: PaymentsFailure };

/** Use case: read a payer again, e.g. when the page is reloaded. */
export class FindPayer {
  constructor(private readonly gateway: PaymentsGateway) {}

  async execute(payerId: string): Promise<PayerLookup> {
    try {
      return { kind: 'found', payer: await this.gateway.find(payerId) };
    } catch (error) {
      if (!(error instanceof PaymentsFailure)) throw error;
      return { kind: 'failed', failure: error };
    }
  }
}
