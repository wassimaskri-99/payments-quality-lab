import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  type ElementRef,
  inject,
  Injector,
  input,
  signal,
  viewChild,
  viewChildren,
} from '@angular/core';
import { NonNullableFormBuilder, ReactiveFormsModule } from '@angular/forms';
import { ChangePassword } from '../application/change-password';
import type { PaymentsFailure } from '../application/payments-gateway';
import type { PasswordChangeProblems, PasswordField } from '../domain/password-change';
import { FailureNotice } from './failure-notice';
import { passwordMessage } from './messages';
import { TextField } from './text-field';

/** In the profile. Closed until it is asked for; what was typed is forgotten when it closes. */
@Component({
  selector: 'app-password-form',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ReactiveFormsModule, FailureNotice, TextField],
  templateUrl: './password-form.html',
})
export class PasswordForm {
  private readonly changePassword = inject(ChangePassword);
  private readonly injector = inject(Injector);
  private readonly fields = viewChildren(TextField);
  private readonly opener = viewChild<ElementRef<HTMLButtonElement>>('opener');
  readonly email = input.required<string>();

  protected readonly form = inject(NonNullableFormBuilder).group({ current: '', next: '' });
  protected readonly opened = signal(false);
  protected readonly changed = signal(false);
  protected readonly sending = signal(false);
  protected readonly failure = signal<PaymentsFailure | undefined>(undefined);
  private readonly problems = signal<PasswordChangeProblems>({});

  protected messageOf(field: PasswordField): string | undefined {
    return passwordMessage(field, this.problems()[field]);
  }

  protected open(): void {
    this.changed.set(false);
    this.opened.set(true);
    this.focusAfterwards(() => this.fields()[0]?.focus());
  }

  protected cancel(): void {
    if (!this.sending()) this.close();
  }

  /** One request at a time: a second click while the first one runs does nothing. */
  protected async submit(): Promise<void> {
    if (this.sending()) return;
    this.sending.set(true);
    const outcome = await this.changePassword.execute(this.form.getRawValue());
    this.sending.set(false);
    this.problems.set(outcome.kind === 'invalid' ? outcome.problems : {});
    this.failure.set(outcome.kind === 'failed' ? outcome.failure : undefined);
    if (outcome.kind === 'invalid') this.fields()[outcome.problems.current ? 0 : 1]?.focus();
    if (outcome.kind !== 'changed') return;
    this.changed.set(true);
    this.close();
  }

  private close(): void {
    this.form.reset();
    this.problems.set({});
    this.failure.set(undefined);
    this.opened.set(false);
    this.focusAfterwards(() => this.opener()?.nativeElement.focus());
  }

  /** The button that was pressed is gone: the keyboard goes on from what replaces it. */
  private focusAfterwards(focus: () => void): void {
    afterNextRender(focus, { injector: this.injector });
  }
}
