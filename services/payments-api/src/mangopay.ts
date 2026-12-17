// Adapter to Mangopay. Same code for both modes:
//  - mock    : MANGOPAY_BASE_URL points to the local mock (Prism, optionally behind WireMock for faults)
//  - sandbox : MANGOPAY_BASE_URL = https://api.sandbox.mangopay.com + real ClientId / API key from .env
//
// Resilience rules (step 1):
//  - every call has a timeout (PROVIDER_TIMEOUT_MS)
//  - network errors, timeouts, 429 and 5xx are retried (PROVIDER_MAX_ATTEMPTS, exponential backoff)
//  - 4xx (except 429) are NOT retried: the request itself is wrong
//  - POST calls carry an Idempotency-Key, the same on every retry, so a retry can never create a second user
export type ProviderMode = 'mock' | 'sandbox';

export interface ProviderConfig {
  mode: ProviderMode;
  baseUrl: string;
  clientId: string;
  apiKey: string;
  timeoutMs: number;
  maxAttempts: number;
  backoffMs: number;
}

export interface NaturalUser {
  Id: string;
  FirstName: string;
  LastName: string;
  Email: string;
  CreationDate: number;
}

export type ProviderFailure = 'TIMEOUT' | 'UNAVAILABLE' | 'REJECTED';

export class ProviderError extends Error {
  constructor(
    message: string,
    readonly kind: ProviderFailure,
    readonly attempts: number,
    readonly status?: number,
  ) {
    super(message);
  }
}

export function loadProviderConfig(env = process.env): ProviderConfig {
  const mode = (env.PROVIDER_MODE ?? 'mock') as ProviderMode;
  if (mode !== 'mock' && mode !== 'sandbox') throw new Error(`PROVIDER_MODE must be mock or sandbox, got ${mode}`);
  if (mode === 'sandbox' && (!env.MANGOPAY_CLIENT_ID || !env.MANGOPAY_API_KEY)) {
    throw new Error('Sandbox mode needs MANGOPAY_CLIENT_ID and MANGOPAY_API_KEY in .env');
  }
  return {
    mode,
    baseUrl: env.MANGOPAY_BASE_URL ?? (mode === 'mock' ? 'http://127.0.0.1:4010' : 'https://api.sandbox.mangopay.com'),
    clientId: env.MANGOPAY_CLIENT_ID ?? 'mock-client',
    apiKey: env.MANGOPAY_API_KEY ?? 'mock-key',
    timeoutMs: Number(env.PROVIDER_TIMEOUT_MS ?? 3000),
    maxAttempts: Number(env.PROVIDER_MAX_ATTEMPTS ?? 3),
    backoffMs: Number(env.PROVIDER_BACKOFF_MS ?? 100),
  };
}

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const retryable = (status: number) => status === 429 || status >= 500;

export class MangopayClient {
  private token?: { value: string; expiresAt: number };

  constructor(private readonly cfg: ProviderConfig) {}

  private async call<T>(path: string, init: RequestInit): Promise<T> {
    let last: ProviderError | undefined;
    for (let attempt = 1; attempt <= this.cfg.maxAttempts; attempt++) {
      if (attempt > 1) await sleep(this.cfg.backoffMs * 2 ** (attempt - 2));
      let res: Response;
      try {
        res = await fetch(`${this.cfg.baseUrl}${path}`, { ...init, signal: AbortSignal.timeout(this.cfg.timeoutMs) });
      } catch (e) {
        const timedOut = (e as Error).name === 'TimeoutError';
        last = new ProviderError(
          timedOut ? `Provider timed out after ${this.cfg.timeoutMs} ms` : 'Provider unreachable',
          timedOut ? 'TIMEOUT' : 'UNAVAILABLE',
          attempt,
        );
        continue;
      }
      if (res.ok) return (await res.json()) as T;
      await res.body?.cancel();
      if (!retryable(res.status)) {
        throw new ProviderError(`Provider rejected the request (${res.status})`, 'REJECTED', attempt, res.status);
      }
      last = new ProviderError(`Provider answered ${res.status}`, 'UNAVAILABLE', attempt, res.status);
    }
    throw last!;
  }

  private async bearer(): Promise<string> {
    if (this.token && this.token.expiresAt > Date.now() + 30_000) return this.token.value;
    const basic = Buffer.from(`${this.cfg.clientId}:${this.cfg.apiKey}`).toString('base64');
    const t = await this.call<{ access_token: string; expires_in: number }>('/v2.01/oauth/token', {
      method: 'POST',
      headers: { Authorization: `Basic ${basic}`, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'grant_type=client_credentials',
    });
    this.token = { value: t.access_token, expiresAt: Date.now() + t.expires_in * 1000 };
    return t.access_token;
  }

  async createNaturalUser(
    input: { firstName: string; lastName: string; email: string },
    idempotencyKey: string,
  ): Promise<NaturalUser> {
    const token = await this.bearer();
    return this.call<NaturalUser>(`/v2.01/${encodeURIComponent(this.cfg.clientId)}/users/natural`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        'Idempotency-Key': idempotencyKey,
      },
      body: JSON.stringify({
        FirstName: input.firstName,
        LastName: input.lastName,
        Email: input.email,
        UserCategory: 'PAYER',
        TermsAndConditionsAccepted: true,
        Tag: 'payments-quality-lab',
      }),
    });
  }
}
