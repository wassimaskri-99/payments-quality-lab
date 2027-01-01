import type { Payer } from '../../domain/payer/payer.js';
import { Email, PayerId, PersonName } from '../../domain/payer/value-objects.js';
import { restoreStored } from '../persistence/restore-stored.js';
import type { Codec } from './leased-idempotency-store.js';

/** The response kept for a replay of POST /users. Contains an email: personal data, purged with its key. */
interface StoredPayerResponse {
  readonly id: string;
  readonly firstName: string;
  readonly lastName: string;
  readonly email: string;
  readonly providerUserId: string;
  readonly createdAt: string;
}

export const payerResponseCodec: Codec<Payer> = {
  encode: (payer): StoredPayerResponse => ({ ...payer, createdAt: payer.createdAt.toISOString() }),
  decode: raw => {
    const stored = raw as StoredPayerResponse; // written by encode above, re-validated by the value objects
    return restoreStored('payer', () => ({
      id: PayerId.parse(stored.id),
      firstName: PersonName.parse(stored.firstName, 'firstName'),
      lastName: PersonName.parse(stored.lastName, 'lastName'),
      email: Email.parse(stored.email),
      providerUserId: stored.providerUserId,
      createdAt: new Date(stored.createdAt),
    }));
  },
};
