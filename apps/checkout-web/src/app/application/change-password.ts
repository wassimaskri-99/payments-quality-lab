import { checkPasswordChange, type PasswordChange, type PasswordChangeProblems } from '../domain/password-change';
import type { AccountsGateway } from './accounts-gateway';
import type { PaymentsFailure } from './payments-gateway';
import { resultOf } from './result';

export type ChangePasswordOutcome =
  | { readonly kind: 'changed' }
  | { readonly kind: 'invalid'; readonly problems: PasswordChangeProblems }
  | { readonly kind: 'failed'; readonly failure: PaymentsFailure };

/** Use case: another password. A wrong current one is a mistake in a field, not a failure. */
export class ChangePassword {
  constructor(private readonly gateway: Pick<AccountsGateway, 'changePassword'>) {}

  /** Calls the API only when the new password can be accepted. */
  async execute(change: PasswordChange): Promise<ChangePasswordOutcome> {
    const problems = checkPasswordChange(change);
    if (Object.keys(problems).length > 0) return { kind: 'invalid', problems };
    const result = await resultOf(this.gateway.changePassword(change));
    if (result.kind === 'done') return { kind: 'changed' };
    return result.failure.kind === 'wrongCredentials' ? { kind: 'invalid', problems: { current: 'invalid' } } : result;
  }
}
