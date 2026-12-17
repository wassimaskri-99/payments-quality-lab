// Wire format of the Mangopay API (PascalCase). Never leaves infrastructure/mangopay.
export interface MangopayTokenDto {
  readonly access_token: string;
  readonly token_type: string;
  readonly expires_in: number;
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
