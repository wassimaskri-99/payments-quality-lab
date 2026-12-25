// checkout-client: the small TypeScript library a checkout front-end would use to talk to payments-api.
// It is the Pact CONSUMER: its contract tests record exactly what it sends and what it relies on.
export interface CreateUserInput {
  firstName: string;
  lastName: string;
  email: string;
}

export interface User {
  id: string;
  firstName: string;
  lastName: string;
  email: string;
  providerUserId: string;
  createdAt: string;
}

export interface Money {
  /** Integer cents. */
  value: number;
  currency: 'EUR' | 'USD' | 'GBP';
}

export interface CreatePayinInput {
  payerId: string;
  amount: Money;
  returnUrl: string;
}

export interface Payin extends CreatePayinInput {
  id: string;
  status: 'CREATED' | 'SUCCEEDED' | 'FAILED';
  /** Mangopay ResultCode, only when the status is FAILED. */
  failureCode?: string;
  /** Where the payer enters the card. */
  redirectUrl: string;
}

export class PaymentsApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    /** X-Request-Id of the answer: what a user can give to the support. */
    readonly requestId?: string,
    /** Retry-After, when the API asks to wait. */
    readonly retryAfterSeconds?: number,
  ) {
    super(message);
    this.name = 'PaymentsApiError';
  }
}

/**
 * Nobody should wait longer. The slowest answers of the API take more than a minute (every call to Mangopay with all
 * its retries): giving up before them is safe, as long as the next try sends the same key.
 */
const DEFAULT_TIMEOUT_MS = 35_000;

function errorOf(res: Response, body: unknown): PaymentsApiError {
  const { code = 'UNREADABLE_ANSWER', message = `HTTP ${res.status}` } = (body ?? {}) as Partial<
    Record<'code' | 'message', string>
  >;
  const retryAfter = res.headers.get('Retry-After');
  return new PaymentsApiError(
    res.status,
    code,
    message,
    res.headers.get('X-Request-Id') ?? undefined,
    retryAfter === null ? undefined : Number(retryAfter),
  );
}

export class PaymentsClient {
  constructor(
    private readonly baseUrl: string,
    private readonly timeoutMs = DEFAULT_TIMEOUT_MS,
  ) {}

  /** Rejects with PaymentsApiError when the API answers, with the error of fetch when it does not. */
  private async send<T>(path: string, init: RequestInit): Promise<T> {
    const res = await fetch(`${this.baseUrl}${path}`, { ...init, signal: AbortSignal.timeout(this.timeoutMs) });
    // a proxy in front of the API can answer with something else than JSON
    const body = (await res.json().catch(() => undefined)) as unknown;
    if (!res.ok || body === undefined) throw errorOf(res, body);
    return body as T;
  }

  /** Creates a payer. The same idempotencyKey must be reused when the call is retried. */
  createUser(input: CreateUserInput, idempotencyKey: string): Promise<User> {
    return this.create('/users', input, idempotencyKey);
  }

  getUser(id: string): Promise<User> {
    return this.send<User>(`/users/${encodeURIComponent(id)}`, { method: 'GET' });
  }

  /** Starts a card payment. Same rule for the key as createUser. */
  createPayin(input: CreatePayinInput, idempotencyKey: string): Promise<Payin> {
    return this.create('/payins', input, idempotencyKey);
  }

  getPayin(id: string): Promise<Payin> {
    return this.send<Payin>(`/payins/${encodeURIComponent(id)}`, { method: 'GET' });
  }

  private create<T>(path: string, input: object, idempotencyKey: string): Promise<T> {
    return this.send<T>(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': idempotencyKey },
      body: JSON.stringify(input),
    });
  }
}
