import type { PayerIdentity } from '../../domain/payer/payer.js';
import { ProviderFailure } from '../../application/ports/payment-provider.js';
import type { MangopayCreateNaturalUserDto, MangopayNaturalUserDto } from './mangopay.dto.js';

export const toCreateNaturalUserDto = (p: PayerIdentity): MangopayCreateNaturalUserDto => ({
  FirstName: p.firstName,
  LastName: p.lastName,
  Email: p.email,
  UserCategory: 'PAYER',
  TermsAndConditionsAccepted: true,
  Tag: 'payments-quality-lab',
});

/** Never trust the provider's payload: a 200 without an Id is a provider failure, not a payer. */
export function fromNaturalUserDto(body: unknown): { providerUserId: string } {
  const dto = body as Partial<MangopayNaturalUserDto> | null;
  if (!dto || typeof dto.Id !== 'string' || dto.Id.length === 0) {
    throw new ProviderFailure('REJECTED', 'Provider answered without a user Id', 1);
  }
  return { providerUserId: dto.Id };
}
