import {
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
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
  /** The submission whose answer is waited for on this page; undefined once the person has left it. */
  private current: symbol | undefined;
  /** The payment this form has sent the person to. */
  private left: string | undefined;
  private readonly problem = signal<AmountProblem | undefined>(undefined);
  protected readonly message = computed(() => amountMessage(this.problem()));

  constructor() {
    inject(DestroyRef).onDestroy(() => (this.current = undefined));
  }

  /**
   * One request at a time. After a success the button stays off: the browser is leaving the page.
   * An answer that comes once the person has left sends nobody anywhere.
   */
  protected async submit(): Promise<void> {
    if (this.sending()) return;
    this.sending.set(true);
    const submission = (this.current = Symbol());
    try {
      const outcome = await this.startPayment.execute(this.payerId(), this.form.getRawValue().amount);
      if (submission !== this.current) return;
      this.show(outcome);
      if (outcome.kind === 'started') return this.leaveFor(outcome);
      if (outcome.kind === 'alreadyPaid') await this.router.navigate(['/espace/paiements', outcome.paymentId]);
      this.sending.set(false);
    } catch (error) {
      this.sending.set(false);
      throw error;
    }
  }

  /**
   * "Back" from Mangopay can show this page exactly as it was left: the button must work again. The amount of a payment
   * whose result was seen since goes away: one click would pay it a second time.
   */
  protected shownAgain(event: PageTransitionEvent): void {
    if (!event.persisted) return;
    this.current = undefined;
    if (this.left !== undefined && !this.startPayment.isInProgress(this.left)) this.form.reset();
    this.sending.set(false);
  }

  private leaveFor({ paymentId, redirectUrl }: PaymentStart & { readonly kind: 'started' }): void {
    this.left = paymentId;
    this.startPayment.opened(paymentId);
    this.document.location.assign(redirectUrl);
  }

  private show(outcome: PaymentStart): void {
    this.problem.set(outcome.kind === 'invalid' ? outcome.problem : undefined);
    this.failure.set(outcome.kind === 'failed' ? outcome.failure : undefined);
    if (outcome.kind === 'invalid') this.field().nativeElement.focus();
  }
}
