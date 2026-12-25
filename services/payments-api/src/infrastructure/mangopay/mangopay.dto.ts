// Wire format of the Mangopay API (PascalCase). Never leaves infrastructure/mangopay.
export interface MangopayTokenDto {
  readonly access_token: string;
  readonly token_type: string;
  readonly expires_in: number;
}

/** GET /responses/{IdempotencyKey}: the answer to the first request that carried this key. */
export interface MangopayApiResponseDto {
  readonly StatusCode: string;
  readonly Resource: unknown;
}

export interface MangopayCreateNaturalUserDto {
  readonly FirstName: string;
  readonly LastName: string;
  readonly Email: string;
  readonly UserCategory: 'PAYER' | 'OWNER';
  readonly TermsAndConditionsAccepted: boolean;
  readonly Tag?: string;
}

export interface MangopayNaturalUserDto {
  readonly Id: string;
  readonly FirstName: string;
  readonly LastName: string;
  readonly Email: string;
  readonly PersonType: 'NATURAL';
  readonly UserCategory: 'PAYER' | 'OWNER';
  readonly CreationDate: number;
  readonly Tag?: string;
}

export interface MangopayMoneyDto {
  readonly Currency: string;
  /** Integer cents, like ours. */
  readonly Amount: number;
}

export interface MangopayCreateCardWebPayInDto {
  readonly AuthorId: string;
  readonly CreditedWalletId: string;
  readonly DebitedFunds: MangopayMoneyDto;
  readonly Fees: MangopayMoneyDto;
  readonly ReturnURL: string;
  readonly CardType: 'CB_VISA_MASTERCARD';
  readonly Culture: 'FR';
  readonly SecureMode: 'DEFAULT';
  readonly Tag?: string;
}

export interface MangopayCreateRefundDto {
  readonly AuthorId: string;
  readonly DebitedFunds: MangopayMoneyDto;
  readonly Fees: MangopayMoneyDto;
  readonly Tag?: string;
}

export interface MangopayRefundDto {
  readonly Id: string;
  readonly Status: 'CREATED' | 'SUCCEEDED' | 'FAILED';
  readonly ResultCode?: string | null;
  readonly DebitedFunds: MangopayMoneyDto;
  /** The pay-in. */
  readonly InitialTransactionId: string;
  /** What we sent with the request, given back as it is. */
  readonly Tag?: string;
}

export interface MangopayCardWebPayInDto {
  readonly Id: string;
  readonly Status: 'CREATED' | 'SUCCEEDED' | 'FAILED';
  readonly ResultCode?: string | null;
  readonly RedirectURL?: string;
  readonly DebitedFunds: MangopayMoneyDto;
}
