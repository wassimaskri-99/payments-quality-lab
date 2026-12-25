import { type CardPayinRequest, ProviderFailure } from '../../application/ports/payment-provider.js';
import type { PayinOutcome } from '../../domain/payin/payin.js';
import type { Money } from '../../domain/payin/value-objects.js';
import type { MangopayCardWebPayInDto, MangopayCreateCardWebPayInDto } from './mangopay.dto.js';

export const toCreateCardWebPayInDto = (
  { providerUserId, amount, returnUrl }: CardPayinRequest,
  walletId: string,
): MangopayCreateCardWebPayInDto => ({
  AuthorId: providerUserId,
  CreditedWalletId: walletId,
  DebitedFunds: { Currency: amount.currency, Amount: amount.value },
  Fees: { Currency: amount.currency, Amount: 0 },
  ReturnURL: returnUrl,
  CardType: 'CB_VISA_MASTERCARD',
  Culture: 'FR',
  SecureMode: 'DEFAULT',
  Tag: 'payments-quality-lab',
});

const isWebAddress = (url: unknown): url is string => typeof url === 'string' && /^https?:\/\//.test(url);

/** Never trust the provider's payload: without an id and a page to go to, there is no pay-in. */
export function fromCreatedPayInDto(body: unknown): { providerPayinId: string; redirectUrl: string } {
  const { Id, RedirectURL } = (body ?? {}) as Partial<MangopayCardWebPayInDto>;
  if (typeof Id !== 'string' || Id === '' || !isWebAddress(RedirectURL)) {
    throw new ProviderFailure('REJECTED', 'Provider answered without a pay-in Id or a RedirectURL', 1);
  }
  return { providerPayinId: Id, redirectUrl: RedirectURL };
}

const FAILURE_CODE = /^[0-9]{6}$/;

/** The result of the pay-in we asked for, of the amount we asked for: anything else proves nothing. */
export function toPayinOutcome(body: unknown, id: string, amount: Money): PayinOutcome | undefined {
  const { Id, Status, ResultCode, DebitedFunds } = (body ?? {}) as Partial<MangopayCardWebPayInDto>;
  const ours = Id === id && DebitedFunds?.Amount === amount.value && DebitedFunds.Currency === amount.currency;
  if (!ours) throw new ProviderFailure('UNAVAILABLE', 'Provider answered about another pay-in or amount', 1);
  if (Status === 'SUCCEEDED') return { status: 'SUCCEEDED' };
  if (Status !== 'FAILED') return undefined;
  return { status: 'FAILED', ...(ResultCode && FAILURE_CODE.test(ResultCode) ? { failureCode: ResultCode } : {}) };
}
