import type { Payin, PayinStatus } from '../../domain/payin/payin.js';
import { Money, PayinId } from '../../domain/payin/value-objects.js';
import { PayerId } from '../../domain/payer/value-objects.js';
import { restoreStored } from '../persistence/restore-stored.js';
import type { Codec } from './leased-idempotency-store.js';

/** The response kept for a replay of POST /payins: the pay-in as it was created, whatever happened to it since. */
interface StoredPayinResponse {
  readonly id: string;
  readonly payerId: string;
  readonly providerPayinId: string;
  readonly amount: { readonly value: number; readonly currency: string };
  readonly status: PayinStatus;
  readonly returnUrl: string;
  readonly redirectUrl: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export const payinResponseCodec: Codec<Payin> = {
  encode: (payin): StoredPayinResponse => ({
    ...payin,
    createdAt: payin.createdAt.toISOString(),
    updatedAt: payin.updatedAt.toISOString(),
  }),
  decode: raw => {
    const stored = raw as StoredPayinResponse; // written by encode above, re-validated by the value objects
    return restoreStored('pay-in', () => ({
      ...stored,
      id: PayinId.parse(stored.id),
      payerId: PayerId.parse(stored.payerId),
      amount: Money.create(stored.amount.value, stored.amount.currency),
      createdAt: new Date(stored.createdAt),
      updatedAt: new Date(stored.updatedAt),
    }));
  },
};
