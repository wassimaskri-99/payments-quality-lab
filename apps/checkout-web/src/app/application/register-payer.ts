import type { Payer } from '../domain/payer';
import { checkDraft, type DraftProblems, type PayerDraft, sameDraft } from '../domain/payer-draft';
import { PaymentsFailure, type PaymentsGateway } from './payments-gateway';

export type RegistrationOutcome =
  | { readonly kind: 'registered'; readonly payer: Payer }
  | { readonly kind: 'invalid'; readonly problems: DraftProblems }
  | { readonly kind: 'failed'; readonly failure: PaymentsFailure };

/**
 * Use case: register the person as a payer, once, whatever the number of clicks and retries.
 * It remembers the last request and its key: the same details are the same request (same key), so a retry after a lost
 * answer finds the payer already created; corrected details are another request (new key).
 */
export class RegisterPayer {
  private last: { readonly draft: PayerDraft; readonly key: string } | undefined;

  constructor(
    private readonly gateway: PaymentsGateway,
    private readonly newKey: () => string,
  ) {}

  /** Calls the API only when the details can be accepted. */
  async execute(raw: PayerDraft): Promise<RegistrationOutcome> {
    const checked = checkDraft(raw);
    if (!checked.ok) return { kind: 'invalid', problems: checked.problems };
    const { draft, key } = this.requestFor(checked.draft);
    try {
      return { kind: 'registered', payer: await this.gateway.register(draft, key) };
    } catch (error) {
      if (!(error instanceof PaymentsFailure)) throw error;
      if (error.kind === 'keyReused') this.last = undefined;
      return { kind: 'failed', failure: error };
    }
  }

  private requestFor(draft: PayerDraft): { readonly draft: PayerDraft; readonly key: string } {
    if (!this.last || !sameDraft(this.last.draft, draft)) this.last = { draft, key: this.newKey() };
    return this.last;
  }
}
