import {
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  inject,
  input,
  signal,
  viewChildren,
} from '@angular/core';
import { NonNullableFormBuilder, ReactiveFormsModule } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import type { PaymentsFailure } from '../application/payments-gateway';
import { SignIn } from '../application/sessions';
import { returnPath } from '../domain/session';
import { CurrentSession, homeOf } from './current-session';
import { FailureNotice } from './failure-notice';
import { TextField } from './text-field';

@Component({
  selector: 'app-sign-in-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ReactiveFormsModule, RouterLink, FailureNotice, TextField],
  templateUrl: './sign-in-page.html',
})
export class SignInPage {
  private readonly signIn = inject(SignIn);
  private readonly current = inject(CurrentSession);
  private readonly router = inject(Router);
  private readonly fields = viewChildren(TextField);
  private closed = false;

  // from the address: why the person is here, and where to go afterwards. Nothing personal.
  readonly retour = input<string>();
  readonly fin = input<string>();
  readonly deconnexion = input<string>();
  readonly inscription = input<string>();
  protected readonly reason = computed(() => {
    if (this.fin()) return 'Votre session est terminée. Connectez-vous pour reprendre où vous en étiez.';
    if (this.deconnexion()) return 'Vous êtes déconnecté.';
    return this.inscription() ? 'Votre compte est créé. Connectez-vous pour continuer.' : undefined;
  });

  protected readonly form = inject(NonNullableFormBuilder).group({ email: '', password: '' });
  protected readonly sending = signal(false);
  protected readonly missing = signal({ email: false, password: false });
  protected readonly failure = signal<PaymentsFailure | undefined>(undefined);

  constructor() {
    inject(DestroyRef).onDestroy(() => (this.closed = true));
  }

  /** One request at a time: a second click while the first one runs does nothing. */
  protected async submit(): Promise<void> {
    if (this.sending()) return;
    const { email, password } = this.form.getRawValue();
    this.missing.set({ email: email.trim() === '', password: password === '' });
    if (this.missing().email || this.missing().password) return this.fields()[this.missing().email ? 0 : 1]?.focus();
    this.sending.set(true);
    const result = await this.signIn.execute({ email, password });
    this.sending.set(false);
    this.failure.set(result.kind === 'failed' ? result.failure : undefined);
    if (result.kind === 'failed') return;
    this.current.opened(result.value); // also when the person has left: the browser has the cookie
    if (this.closed) return;
    const home = homeOf(result.value.role);
    await this.router.navigateByUrl(returnPath(this.retour()) ?? home, { replaceUrl: true });
  }
}
