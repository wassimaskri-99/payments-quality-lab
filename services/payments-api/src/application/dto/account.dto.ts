import type { CreatePayerCommand } from './payer.dto.js';

export interface CreateAccountCommand extends CreatePayerCommand {
  readonly password: string;
}
