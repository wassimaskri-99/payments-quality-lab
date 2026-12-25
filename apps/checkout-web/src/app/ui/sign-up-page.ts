import { ChangeDetectionStrategy, Component, DestroyRef, inject, signal, viewChildren } from '@angular/core';
import { NonNullableFormBuilder, ReactiveFormsModule } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import type { Credentials } from '../application/accounts-gateway';
import type { PaymentsFailure } from '../application/payments-gateway';
import { SignIn } from '../application/sessions';
import { SignUp } from '../application/sign-up';
import type { AccountField, DraftProblems } from '../domain/payer-draft';
import { CurrentSession } from './current-session';
import { FailureNotice } from './failure-notice';
import { fieldMessage } from './messages';
import { TextField } from './text-field';

interface Field {
  readonly name: AccountField;
  readonly label: string;
  readonly type: 'text' | 'email' | 'password';
  readonly autocomplete: AutoFill;
  readonly hint?: string;
}
const PASSWORD_HINT =
  'Au moins 12 caractères, par exemple une phrase. Retenez-le bien : perdu, il ne peut pas être retrouvé.';
const FIELDS: readonly Field[] = [
  { name: 'firstName', label: 'Prénom', type: 'text', autocomplete: 'given-name' },
  { name: 'lastName', label: 'Nom', type: 'text', autocomplete: 'family-name' },
  { name: 'email', label: 'Adresse e-mail', type: 'email', autocomplete: 'email' },
  { name: 'password', label: 'Mot de passe', type: 'password', autocomplete: 'new-password', hint: PASSWORD_HINT },
];

@Component({
  selector: 'app-sign-up-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ReactiveFormsModule, RouterLink, FailureNotice, TextField],
  templateUrl: './sign-up-page.html',
})
export class SignUpPage {
  private readonly signUp = inject(SignUp);
  private readonly signIn = inject(SignIn);
  private readonly current = inject(CurrentSession);
  private readonly router = inject(Router);
  private readonly inputs = viewChildren(TextField);

  protected readonly fields = FIELDS;
  protected readonly form = inject(NonNullableFormBuilder).group({
    firstName: '',
    lastName: '',
    email: '',
    password: '',
  });
  protected readonly sending = signal(false);
  protected readonly problems = signal<DraftProblems>({});
  protected readonly failure = signal<PaymentsFailure | undefined>(undefined);

  private closed = false;

  constructor() {
    inject(DestroyRef).onDestroy(() => (this.closed = true));
  }

  protected messageOf(field: AccountField): string | undefined {
    return fieldMessage(field, this.problems()[field]);
  }

  /** One request at a time: a second click while the first one runs does nothing. */
  protected async submit(): Promise<void> {
    if (this.sending()) return;
    this.sending.set(true);
    try {
      const details = this.form.getRawValue();
      const outcome = await this.signUp.execute(details);
      if (this.closed) return; // a late answer does not take the person away from another page, nor signs in
      this.problems.set(outcome.kind === 'invalid' ? outcome.problems : {});
      this.failure.set(outcome.kind === 'failed' ? outcome.failure : undefined);
      if (outcome.kind === 'invalid') this.focusFirst(outcome.problems);
      if (outcome.kind === 'created') await this.enter(details);
    } finally {
      this.sending.set(false);
    }
  }

  /** The account exists. If the session does not open, the sign-in page takes over. `replaceUrl`: no way back here. */
  private async enter(credentials: Credentials): Promise<void> {
    const result = await this.signIn.execute(credentials);
    if (result.kind === 'done') this.current.opened(result.value);
    if (this.closed) return;
    const next = result.kind === 'done' ? '/espace/payer' : '/connexion?inscription=1';
    await this.router.navigateByUrl(next, { replaceUrl: true });
  }

  private focusFirst(problems: DraftProblems): void {
    const index = FIELDS.findIndex(({ name }) => problems[name] !== undefined);
    this.inputs()[index]?.focus();
  }
}
