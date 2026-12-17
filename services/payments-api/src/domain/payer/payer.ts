import type { Email, PayerId, PersonName } from './value-objects.js';

/** Entity: a person who pays on the platform, known at Mangopay as a Natural User (PAYER). */
export interface Payer {
  readonly id: PayerId;
  readonly firstName: PersonName;
  readonly lastName: PersonName;
  readonly email: Email;
  readonly providerUserId: string;
  readonly createdAt: Date;
}

export interface PayerIdentity {
  readonly firstName: PersonName;
  readonly lastName: PersonName;
  readonly email: Email;
}

export function registerPayer(
  identity: PayerIdentity,
  ids: { id: PayerId; providerUserId: string },
  createdAt: Date,
): Payer {
  return { ...identity, ...ids, createdAt };
}
