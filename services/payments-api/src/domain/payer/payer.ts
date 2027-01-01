import { Email, type PayerId, PersonName } from './value-objects.js';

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

/** The identity somebody typed; throws when a part of it is not valid. */
export const parseIdentity = (raw: { readonly firstName: string; readonly lastName: string; readonly email: string }) =>
  ({
    firstName: PersonName.parse(raw.firstName, 'firstName'),
    lastName: PersonName.parse(raw.lastName, 'lastName'),
    email: Email.parse(raw.email),
  }) satisfies PayerIdentity;

export function registerPayer(
  identity: PayerIdentity,
  ids: { id: PayerId; providerUserId: string },
  createdAt: Date,
): Payer {
  return { ...identity, ...ids, createdAt };
}
