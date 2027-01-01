import type { PasswordChange } from '../domain/password-change';
import type { Payer } from '../domain/payer';
import type { AccountDraft } from '../domain/payer-draft';
import type { Session } from '../domain/session';

export interface Credentials {
  readonly email: string;
  readonly password: string;
}

/** Port to payments-api: accounts and session. Throws PaymentsFailure only. */
export interface AccountsGateway {
  /** Creates the account once for one key: the same key must be sent when the same request is tried again. */
  createAccount(draft: AccountDraft, idempotencyKey: string): Promise<Payer>;
  signIn(credentials: Credentials): Promise<Session>;
  /** Also a success when nobody was signed in. */
  signOut(): Promise<void>;
  /** Of the person who is signed in. Their other sessions are closed. `wrongCredentials`: not the current password. */
  changePassword(change: PasswordChange): Promise<void>;
  /** undefined = nobody is signed in. */
  readSession(): Promise<Session | undefined>;
}
