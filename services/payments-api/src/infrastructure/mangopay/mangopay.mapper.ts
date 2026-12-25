import type { PayerIdentity } from '../../domain/payer/payer.js';
import { ProviderFailure } from '../../application/ports/payment-provider.js';
import type {
  MangopayApiResponseDto,
  MangopayCreateNaturalUserDto,
  MangopayNaturalUserDto,
  MangopayTokenDto,
} from './mangopay.dto.js';
import type { ProviderAnswer } from './resilient-http.js';

export const toCreateNaturalUserDto = (p: PayerIdentity): MangopayCreateNaturalUserDto => ({
  FirstName: p.firstName,
  LastName: p.lastName,
  Email: p.email,
  UserCategory: 'PAYER',
  TermsAndConditionsAccepted: true,
  Tag: 'payments-quality-lab',
});

/** Without a usable token there is no call to make: "Bearer undefined" would only get a 401. */
export function fromTokenDto({ body, attempts }: ProviderAnswer): { value: string; lifeMs: number } {
  const { access_token: value, expires_in: seconds } = (body ?? {}) as Partial<MangopayTokenDto>;
  if (typeof value !== 'string' || value === '' || typeof seconds !== 'number') {
    throw new ProviderFailure('UNAVAILABLE', 'Provider answered without a usable token', attempts);
  }
  return { value, lifeMs: seconds * 1000 };
}

/**
 * Never trust the provider's payload: a 200 without an Id is a provider failure, not a payer. "Unavailable", not
 * "rejected": the user may exist, so the client must send the same request again, not a corrected one (ADR 0012).
 */
export function fromNaturalUserDto({ body, attempts }: ProviderAnswer): { providerUserId: string } {
  const dto = body as Partial<MangopayNaturalUserDto> | null;
  if (!dto || typeof dto.Id !== 'string' || dto.Id.length === 0) {
    throw new ProviderFailure('UNAVAILABLE', 'Provider answered without a user Id', attempts);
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
