import type { CreatePayerCommand } from './payer.dto.js';

export interface CreateAccountCommand extends CreatePayerCommand {
  readonly password: string;
}

export interface ChangePasswordCommand {
  /** Of the session that asks, and that stays open. */
  readonly token: string;
  readonly currentPassword: string;
  readonly newPassword: string;
}
