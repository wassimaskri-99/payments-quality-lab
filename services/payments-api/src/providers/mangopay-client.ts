import type { ProviderConfig } from '../config.js';
import type { NewUser } from '../domain/user.js';

// Adapter to the Mangopay API (mock = Prism behind WireMock, or the real sandbox).
// Resilience rules:
//  - every call has a timeout
//  - network errors, timeouts, 429 and 5xx are retried with exponential backoff
//  - other 4xx are NOT retried: the request itself is wrong
//  - POST calls carry an Idempotency-Key, the same on every retry, so a retry can never create a second user
export type ProviderFailure = 'TIMEOUT' | 'UNAVAILABLE' | 'REJECTED';

export class ProviderError extends Error {
  constructor(
    message: string,
    readonly kind: ProviderFailure,
    readonly attempts: number,
    readonly status?: number,
  ) {
    super(message);
    this.name = 'ProviderError';
  }
}

export interface NaturalUser {
  readonly Id: string;
  readonly FirstName: string;
  readonly LastName: string;
  readonly Email: string;
  readonly CreationDate: number;
}

interface TokenResponse {
  readonly access_token: string;
  readonly expires_in: number;
}

const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
const isRetryable = (status: number) => status === 429 || status >= 500;
const TOKEN_REFRESH_MARGIN_MS = 30_000;

export class MangopayClient {
  private token: { value: string; expiresAt: number } | undefined;

  constructor(private readonly cfg: ProviderConfig) {}

  async createNaturalUser(user: NewUser, idempotencyKey: string): Promise<NaturalUser> {
    const token = await this.bearer();
    return this.call<NaturalUser>(`/v2.01/${encodeURIComponent(this.cfg.clientId)}/users/natural`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        'Idempotency-Key': idempotencyKey,
      },
      body: JSON.stringify({
        FirstName: user.firstName,
        LastName: user.lastName,
        Email: user.email,
        UserCategory: 'PAYER',
        TermsAndConditionsAccepted: true,
        Tag: 'payments-quality-lab',
      }),
    });
  }

  private async bearer(): Promise<string> {
    if (this.token && this.token.expiresAt > Date.now() + TOKEN_REFRESH_MARGIN_MS) return this.token.value;
    const basic = Buffer.from(`${this.cfg.clientId}:${this.cfg.apiKey}`).toString('base64');
    const t = await this.call<TokenResponse>('/v2.01/oauth/token', {
      method: 'POST',
      headers: { Authorization: `Basic ${basic}`, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'grant_type=client_credentials',
    });
    this.token = { value: t.access_token, expiresAt: Date.now() + t.expires_in * 1000 };
    return t.access_token;
  }

  private async call<T>(path: string, init: RequestInit): Promise<T> {
    let lastError: ProviderError | undefined;
    for (let attempt = 1; attempt <= this.cfg.maxAttempts; attempt++) {
      if (attempt > 1) await sleep(this.cfg.backoffMs * 2 ** (attempt - 2));
      const outcome = await this.attempt<T>(path, init, attempt);
      if (outcome.ok) return outcome.value;
      if (outcome.error.kind === 'REJECTED') throw outcome.error;
      lastError = outcome.error;
    }
    throw lastError ?? new ProviderError('No attempt was made', 'UNAVAILABLE', 0);
  }

  private async attempt<T>(
    path: string,
    init: RequestInit,
    attempt: number,
  ): Promise<{ ok: true; value: T } | { ok: false; error: ProviderError }> {
    let res: Response;
    try {
      res = await fetch(`${this.cfg.baseUrl}${path}`, { ...init, signal: AbortSignal.timeout(this.cfg.timeoutMs) });
    } catch (e) {
      const timedOut = e instanceof Error && e.name === 'TimeoutError';
      const message = timedOut ? `Provider timed out after ${this.cfg.timeoutMs} ms` : 'Provider unreachable';
      return { ok: false, error: new ProviderError(message, timedOut ? 'TIMEOUT' : 'UNAVAILABLE', attempt) };
    }
    if (res.ok) return { ok: true, value: (await res.json()) as T };
    await res.body?.cancel();
    const kind: ProviderFailure = isRetryable(res.status) ? 'UNAVAILABLE' : 'REJECTED';
    const message =
      kind === 'REJECTED' ? `Provider rejected the request (${res.status})` : `Provider answered ${res.status}`;
    return { ok: false, error: new ProviderError(message, kind, attempt, res.status) };
  }
}
