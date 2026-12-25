import type { Payer } from '../domain/payer';
import { type AccountDraft, checkDraft, type DraftProblems, type PayerDraft, sameDraft } from '../domain/payer-draft';
import type { AccountsGateway } from './accounts-gateway';
import type { PaymentsFailure } from './payments-gateway';
import { resultOf } from './result';

export type SignUpOutcome =
  | { readonly kind: 'created'; readonly payer: Payer }
  | { readonly kind: 'invalid'; readonly problems: DraftProblems }
  | { readonly kind: 'failed'; readonly failure: PaymentsFailure };

/**
 * Use case: create the account of the person, once, whatever the number of clicks and retries.
 * It remembers the last request and its key: the same details are the same request (same key), so a retry after a lost
 * answer finds the account already created; corrected details are another request (new key).
 * The password is not remembered. Changed after a lost answer, it gives `keyReused`: the account exists with the
 * first one, and the next try (new key) says so with `emailTaken`.
 */
export class SignUp {
  private last: { readonly details: PayerDraft; readonly key: string } | undefined;

  constructor(
    private readonly gateway: AccountsGateway,
    private readonly newKey: () => string,
  ) {}

  /** Calls the API only when the details can be accepted. */
  async execute(raw: AccountDraft): Promise<SignUpOutcome> {
    const checked = checkDraft(raw);
    if (!checked.ok) return { kind: 'invalid', problems: checked.problems };
    const result = await resultOf(this.gateway.createAccount(checked.draft, this.keyFor(checked.draft)));
    if (result.kind === 'done') return { kind: 'created', payer: result.value };
    if (result.failure.kind === 'keyReused') this.last = undefined;
    return result;
  }

  private keyFor({ firstName, lastName, email }: AccountDraft): string {
    const details = { firstName, lastName, email };
    if (!this.last || !sameDraft(this.last.details, details)) this.last = { details, key: this.newKey() };
    return this.last.key;
  }
}
