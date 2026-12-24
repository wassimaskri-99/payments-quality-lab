import {
  ChangeDetectionStrategy,
  Component,
  computed,
  DOCUMENT,
  type ElementRef,
  inject,
  input,
  signal,
  viewChild,
} from '@angular/core';
import { NonNullableFormBuilder, ReactiveFormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import type { PaymentsFailure } from '../application/payments-gateway';
import { type PaymentStart, StartPayment } from '../application/start-payment';
import type { AmountProblem } from '../domain/amount';
import { FailureNotice } from './failure-notice';
import { amountMessage } from './messages';

/** Asks for an amount, then leaves for the page of Mangopay: no card is ever typed on this site. */
@Component({
  selector: 'app-pay-form',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ReactiveFormsModule, FailureNotice],
  templateUrl: './pay-form.html',
  host: { '(window:pageshow)': 'shownAgain($event)' },
})
export class PayForm {
  private readonly startPayment = inject(StartPayment);
  private readonly router = inject(Router);
  private readonly document = inject(DOCUMENT);
  private readonly field = viewChild.required<ElementRef<HTMLInputElement>>('field');
  readonly payerId = input.required<string>();

  protected readonly form = inject(NonNullableFormBuilder).group({ amount: '' });
  protected readonly sending = signal(false);
  protected readonly failure = signal<PaymentsFailure | undefined>(undefined);
  private readonly problem = signal<AmountProblem | undefined>(undefined);
  protected readonly message = computed(() => amountMessage(this.problem()));

  /** One request at a time. After a success the button stays off: the browser is leaving the page. */
  protected async submit(): Promise<void> {
    if (this.sending()) return;
    this.sending.set(true);
    try {
      const outcome = await this.startPayment.execute(this.payerId(), this.form.getRawValue().amount);
      this.show(outcome);
      if (outcome.kind === 'started') return this.document.location.assign(outcome.redirectUrl);
      if (outcome.kind === 'alreadyPaid') await this.router.navigate(['/paiements', outcome.paymentId]);
      this.sending.set(false);
    } catch (error) {
      this.sending.set(false);
      throw error;
    }
  }

  /** "Back" from Mangopay can show this page exactly as it was left: the button must work again. */
  protected shownAgain(event: PageTransitionEvent): void {
    if (event.persisted) this.sending.set(false);
  }

  private show(outcome: PaymentStart): void {
    this.problem.set(outcome.kind === 'invalid' ? outcome.problem : undefined);
    this.failure.set(outcome.kind === 'failed' ? outcome.failure : undefined);
    if (outcome.kind === 'invalid') this.field().nativeElement.focus();
  }
}
