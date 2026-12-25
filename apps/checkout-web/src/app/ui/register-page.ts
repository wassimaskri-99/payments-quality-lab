import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  type ElementRef,
  inject,
  signal,
  viewChildren,
} from '@angular/core';
import { NonNullableFormBuilder, ReactiveFormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import type { PaymentsFailure } from '../application/payments-gateway';
import { RegisterPayer } from '../application/register-payer';
import type { DraftProblems, PayerField } from '../domain/payer-draft';
import { FailureNotice } from './failure-notice';
import { fieldMessage } from './messages';

const FIELDS = [
  { name: 'firstName', label: 'Prénom', type: 'text', autocomplete: 'given-name' },
  { name: 'lastName', label: 'Nom', type: 'text', autocomplete: 'family-name' },
  { name: 'email', label: 'Adresse e-mail', type: 'email', autocomplete: 'email' },
] as const satisfies readonly { name: PayerField; label: string; type: string; autocomplete: string }[];

@Component({
  selector: 'app-register-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ReactiveFormsModule, FailureNotice],
  templateUrl: './register-page.html',
})
export class RegisterPage {
  private readonly registerPayer = inject(RegisterPayer);
  private readonly router = inject(Router);
  private readonly inputs = viewChildren<ElementRef<HTMLInputElement>>('field');

  protected readonly fields = FIELDS;
  protected readonly form = inject(NonNullableFormBuilder).group({ firstName: '', lastName: '', email: '' });
  protected readonly sending = signal(false);
  protected readonly problems = signal<DraftProblems>({});
  protected readonly failure = signal<PaymentsFailure | undefined>(undefined);

  private closed = false;

  constructor() {
    inject(DestroyRef).onDestroy(() => (this.closed = true));
  }

  protected messageOf(field: PayerField): string | undefined {
    return fieldMessage(field, this.problems()[field]);
  }

  /** One request at a time: a second click while the first one runs does nothing. */
  protected async submit(): Promise<void> {
    if (this.sending()) return;
    this.sending.set(true);
    try {
      const outcome = await this.registerPayer.execute(this.form.getRawValue());
      if (this.closed) return; // a late answer does not take the person away from another page
      this.problems.set(outcome.kind === 'invalid' ? outcome.problems : {});
      this.failure.set(outcome.kind === 'failed' ? outcome.failure : undefined);
      if (outcome.kind === 'invalid') this.focusFirst(outcome.problems);
      if (outcome.kind === 'registered') await this.router.navigate(['/payeurs', outcome.payer.id]);
    } finally {
      this.sending.set(false);
    }
  }

  private focusFirst(problems: DraftProblems): void {
    const index = FIELDS.findIndex(({ name }) => problems[name] !== undefined);
    this.inputs()[index]?.nativeElement.focus();
  }
}
