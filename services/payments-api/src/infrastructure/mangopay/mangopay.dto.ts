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
