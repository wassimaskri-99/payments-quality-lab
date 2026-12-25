import type { PayerIdentity } from '../../domain/payer/payer.js';
import { ProviderFailure } from '../../application/ports/payment-provider.js';
import type { MangopayApiResponseDto, MangopayCreateNaturalUserDto, MangopayNaturalUserDto } from './mangopay.dto.js';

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

const TOO_MANY_REQUESTS = 429;
const isSuccess = (status: number) => status >= 200 && status < 300;
const isRefusal = (status: number) => status >= 400 && status < 500 && status !== TOO_MANY_REQUESTS;

/**
 * The body of the original answer when it was a success; otherwise the failure it stood for. After a 5xx nobody knows
 * whether Mangopay did the work: "unavailable", and never a second creation under another key.
 */
export function fromApiResponseDto(body: unknown, attempts: number): unknown {
  const { StatusCode, Resource } = (body ?? {}) as Partial<MangopayApiResponseDto>;
  const status = Number(StatusCode);
  if (isSuccess(status)) return Resource;
  const kind = isRefusal(status) ? 'REJECTED' : 'UNAVAILABLE';
  const answered = Number.isNaN(status) ? undefined : status;
  throw new ProviderFailure(kind, `Provider had answered ${answered ?? 'nothing readable'}`, attempts, answered);
}
