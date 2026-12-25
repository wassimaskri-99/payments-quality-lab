export interface SignInCommand {
  readonly email: string;
  readonly password: string;
}

export interface SessionView {
  readonly accountId: string;
  readonly role: 'user' | 'admin';
  readonly email: string;
  readonly payerId?: string;
  readonly expiresAt: string;
}

export interface OpenedSession {
  /** For the cookie only. */
  readonly token: string;
  readonly session: SessionView;
}
