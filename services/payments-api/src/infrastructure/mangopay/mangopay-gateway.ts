import type { PayerIdentity } from '../../domain/payer/payer.js';
import type { PaymentProvider } from '../../application/ports/payment-provider.js';
import type { MangopayTokenDto } from './mangopay.dto.js';
import { fromNaturalUserDto, toCreateNaturalUserDto } from './mangopay.mapper.js';
import { callWithRetry, type RetryPolicy } from './resilient-http.js';

export interface MangopayConfig extends RetryPolicy {
  readonly baseUrl: string;
  readonly clientId: string;
  readonly apiKey: string;
}

const TOKEN_REFRESH_MARGIN_MS = 30_000;

/** Adapter: PaymentProvider port -> Mangopay REST API v2.01 (OAuth2 client credentials). */
export class MangopayGateway implements PaymentProvider {
  private token: { value: string; expiresAt: number } | undefined;

  constructor(private readonly cfg: MangopayConfig) {}

  async createPayer(identity: PayerIdentity, idempotencyKey: string): Promise<{ providerUserId: string }> {
    const token = await this.bearer();
    const body = await callWithRetry(
      `${this.cfg.baseUrl}/v2.01/${encodeURIComponent(this.cfg.clientId)}/users/natural`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
          'Idempotency-Key': idempotencyKey,
        },
        body: JSON.stringify(toCreateNaturalUserDto(identity)),
      },
      this.cfg,
    );
    return fromNaturalUserDto(body);
  }

  private async bearer(): Promise<string> {
    if (this.token && this.token.expiresAt > Date.now() + TOKEN_REFRESH_MARGIN_MS) return this.token.value;
    const basic = Buffer.from(`${this.cfg.clientId}:${this.cfg.apiKey}`).toString('base64');
    const dto = (await callWithRetry(
      `${this.cfg.baseUrl}/v2.01/oauth/token`,
      {
        method: 'POST',
        headers: { Authorization: `Basic ${basic}`, 'Content-Type': 'application/x-www-form-urlencoded' },
        body: 'grant_type=client_credentials',
      },
      this.cfg,
    )) as MangopayTokenDto;
    this.token = { value: dto.access_token, expiresAt: Date.now() + dto.expires_in * 1000 };
    return dto.access_token;
  }
}
