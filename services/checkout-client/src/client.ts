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

/** SUCCEEDED and FAILED are final, for a pay-in and for a refund. */
export type OperationStatus = 'CREATED' | 'SUCCEEDED' | 'FAILED';

export interface Payin extends CreatePayinInput {
  id: string;
  status: OperationStatus;
  /** Mangopay ResultCode, only when the status is FAILED. */
  failureCode?: string;
  /** Where the payer enters the card. */
  redirectUrl: string;
  /** What was given back so far, absent when nothing was. */
  refundedAmount?: Money;
  createdAt: string;
  updatedAt: string;
}

export interface CreateAccountInput extends CreateUserInput {
  password: string;
}

export interface Credentials {
  email: string;
  password: string;
}

export interface ChangePasswordInput {
  currentPassword: string;
  newPassword: string;
}

export interface Session {
  accountId: string;
  role: 'user' | 'admin';
  email: string;
  /** Always there for a user, never for an admin. */
  payerId?: string;
  expiresAt: string;
}

/** One page of a list, the newest first. `nextCursor` only when there are others. */
export interface Page<T> {
  items: T[];
  nextCursor?: string;
}

export interface PayinWithPayer {
  payin: Payin;
  payer: User;
}

export interface Refund {
  id: string;
  payinId: string;
  amount: Money;
  status: OperationStatus;
  /** Mangopay ResultCode, only when the status is FAILED and Mangopay gave one. */
  failureCode?: string;
  requestedBy: { accountId: string; email: string };
  createdAt: string;
  updatedAt: string;
}

export interface AdminPayin extends PayinWithPayer {
  /** The oldest first. */
  refunds: Refund[];
}

/** Filters of the pay-ins of everybody, as the API spells them: amounts in cents and dates are texts of a query string. */
export type AdminPayinQuery = Partial<
  Record<
    | 'id'
    | 'payerId'
    | 'status'
    | 'refundStatus'
    | 'currency'
    | 'minAmount'
    | 'maxAmount'
    | 'createdFrom'
    | 'createdTo'
    | 'limit'
    | 'cursor',
    string
  >
>;

export interface Total {
  count: number;
  /** Integer cents. */
  value: number;
}

export interface Waiting {
  count: number;
  abandoned: number;
}

export interface Dashboard {
  from: string;
  to: string;
  totals: {
    currency: Money['currency'];
    created: Total;
    succeeded: Total;
    failed: Total;
    refunded: Total;
  }[];
  /** 0 to 1. Absent when no pay-in of the period is finished. */
  failureRate?: number;
  payinsWithoutResult: Waiting;
  refundsWithoutResult: Waiting;
  /** Absent when the ledger does not answer. */
  ledger?: { currency: Money['currency']; credits: number; debits: number; gap: number }[];
  alerts: (
    | 'FAILURE_RATE_HIGH'
    | 'PAYINS_WITHOUT_RESULT'
    | 'REFUNDS_WITHOUT_RESULT'
    | 'NOTIFICATIONS_MISSING'
    | 'LEDGER_GAP'
    | 'LEDGER_UNAVAILABLE'
  )[];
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

  private fetch(path: string, init: RequestInit): Promise<Response> {
    return fetch(`${this.baseUrl}${path}`, { ...init, signal: AbortSignal.timeout(this.timeoutMs) });
  }

  /** Rejects with PaymentsApiError when the API answers, with the error of fetch when it does not. */
  private async send<T>(path: string, init: RequestInit): Promise<T> {
    const res = await this.fetch(path, init);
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

  /** Creates the payer and the account to sign in with. Same rule for the key as createUser. Opens no session. */
  createAccount(input: CreateAccountInput, idempotencyKey: string): Promise<User> {
    return this.create('/accounts', input, idempotencyKey);
  }

  /** The session itself is a cookie that no script can read: the browser keeps it and sends it back. */
  signIn(credentials: Credentials): Promise<Session> {
    return this.send<Session>('/session', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(credentials),
    });
  }

  readSession(): Promise<Session> {
    return this.send<Session>('/session', { method: 'GET' });
  }

  signOut(): Promise<void> {
    return this.sendForNothing('/session', { method: 'DELETE' });
  }

  /** Not to be sent again without a word to the person: when the answer is lost, the current password may be the new one. */
  changePassword(input: ChangePasswordInput): Promise<void> {
    return this.sendForNothing('/account/password', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    });
  }

  /** The pay-ins of the person who is signed in. */
  listPayins(query: { status?: OperationStatus; cursor?: string } = {}): Promise<Page<Payin>> {
    return this.list('/payins', query);
  }

  adminListPayins(query: AdminPayinQuery = {}): Promise<Page<PayinWithPayer>> {
    return this.list('/admin/payins', query);
  }

  adminReadPayin(id: string): Promise<AdminPayin> {
    return this.send<AdminPayin>(`/admin/payins/${encodeURIComponent(id)}`, { method: 'GET' });
  }

  /** The same key must be sent until an answer is received: it is what makes one refund of several tries. */
  createRefund(payinId: string, amount: Money, idempotencyKey: string): Promise<Refund> {
    return this.create(`/admin/payins/${encodeURIComponent(payinId)}/refunds`, { amount }, idempotencyKey);
  }

  adminListPayers(query: { id?: string; cursor?: string } = {}): Promise<Page<User>> {
    return this.list('/admin/payers', query);
  }

  /** Without a period: the last 24 hours. */
  adminDashboard(period: { from?: string; to?: string } = {}): Promise<Dashboard> {
    return this.list('/admin/dashboard', period);
  }

  /** For the answers without a body. */
  private async sendForNothing(path: string, init: RequestInit): Promise<void> {
    const res = await this.fetch(path, init);
    if (!res.ok) throw errorOf(res, await res.json().catch(() => undefined));
  }

  private list<T>(path: string, query: Readonly<Record<string, string>>): Promise<T> {
    const search = new URLSearchParams(query).toString();
    return this.send<T>(search ? `${path}?${search}` : path, { method: 'GET' });
  }

  private create<T>(path: string, input: object, idempotencyKey: string): Promise<T> {
    return this.send<T>(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': idempotencyKey },
      body: JSON.stringify(input),
    });
  }
}
