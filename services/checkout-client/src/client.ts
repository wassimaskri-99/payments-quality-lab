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

export class PaymentsApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export class PaymentsClient {
  constructor(private readonly baseUrl: string) {}

  private async send<T>(path: string, init: RequestInit): Promise<T> {
    const res = await fetch(`${this.baseUrl}${path}`, init);
    const body = await res.json();
    if (!res.ok) throw new PaymentsApiError(res.status, body.code, body.message);
    return body as T;
  }

  /** Creates a payer. The same idempotencyKey must be reused when the call is retried. */
  createUser(input: CreateUserInput, idempotencyKey: string): Promise<User> {
    return this.send<User>('/users', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': idempotencyKey },
      body: JSON.stringify(input),
    });
  }

  getUser(id: string): Promise<User> {
    return this.send<User>(`/users/${encodeURIComponent(id)}`, { method: 'GET' });
  }
}
