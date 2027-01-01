import { PaymentsFailure } from './payments-gateway';

/** What a call gives to a page: its value, or why there is none. */
export type Result<T> =
  { readonly kind: 'done'; readonly value: T } | { readonly kind: 'failed'; readonly failure: PaymentsFailure };

/** A failure of the gateway is an answer for the person; anything else is a bug, and is not hidden. */
export async function resultOf<T>(call: Promise<T>): Promise<Result<T>> {
  try {
    return { kind: 'done', value: await call };
  } catch (error) {
    if (!(error instanceof PaymentsFailure)) throw error;
    return { kind: 'failed', failure: error };
  }
}
