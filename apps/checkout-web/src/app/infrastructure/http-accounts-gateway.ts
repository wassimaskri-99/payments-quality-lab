import type { PaymentsClient, Session as ApiSession } from '@checkout-client/client';
import type { AccountsGateway, Credentials } from '../application/accounts-gateway';
import { PaymentsFailure } from '../application/payments-gateway';
import type { PasswordChange } from '../domain/password-change';
import type { Payer } from '../domain/payer';
import type { AccountDraft } from '../domain/payer-draft';
import type { Session } from '../domain/session';
import { ApiCalls, toPayer } from './api-calls';

/** Adapter: accounts and session. The session is a cookie that the browser keeps: no script ever sees it. */
export class HttpAccountsGateway implements AccountsGateway {
  /** Its own calls: here, "no session" is an answer and not an accident. */
  private readonly calls = new ApiCalls();

  constructor(
    private readonly client: PaymentsClient,
    /** For what a person does once signed in. */
    private readonly signedInCalls = new ApiCalls(),
  ) {}

  createAccount(draft: AccountDraft, idempotencyKey: string): Promise<Payer> {
    return this.calls.run(this.client.createAccount(draft, idempotencyKey), toPayer);
  }

  signIn(credentials: Credentials): Promise<Session> {
    return this.calls.run(this.client.signIn(credentials), toSession);
  }

  signOut(): Promise<void> {
    return this.calls.run(this.client.signOut(), () => undefined);
  }

  changePassword({ current, next }: PasswordChange): Promise<void> {
    const input = { currentPassword: current, newPassword: next };
    return this.signedInCalls.run(this.client.changePassword(input), () => undefined);
  }

  async readSession(): Promise<Session | undefined> {
    try {
      return await this.calls.run(this.client.readSession(), toSession);
    } catch (error) {
      if (error instanceof PaymentsFailure && error.kind === 'signedOut') return undefined;
      throw error;
    }
  }
}

function toSession({ role, accountId, email, payerId }: ApiSession): Session {
  if (role === 'admin') return { role, accountId, email };
  // the contract promises it to a user: without it there is nothing this person could do
  if (payerId === undefined) throw new PaymentsFailure('unavailable');
  return { role, accountId, email, payerId };
}
