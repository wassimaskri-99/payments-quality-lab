import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  type ElementRef,
  inject,
  Injector,
  input,
  output,
  signal,
  viewChild,
} from '@angular/core';
import { NonNullableFormBuilder, ReactiveFormsModule } from '@angular/forms';
import type { PaymentsFailure } from '../../application/payments-gateway';
import { type RefundOutcome, RefundPayment } from '../../application/refund-payment';
import {
  checkRefund,
  leftToRefund,
  type PaymentRecord,
  type Refund,
  type RefundProblem,
  typedAmount,
} from '../../domain/refund';
import { FailureNotice } from '../failure-notice';
import { amountMessage } from '../messages';
import { money, MoneyPipe } from '../money';
import { TextField } from '../text-field';

/** Nobody knows whether these reached the API: the question stays on the page, and can only be asked again as it is. */
const UNKNOWN: readonly PaymentsFailure['kind'][] = ['unreachable', 'unavailable', 'busy', 'signedOut'];

/** What the admin reads after an answer. CREATED is never said to be done. */
const TOLD: Readonly<Record<Refund['status'], (amount: string) => string>> = {
  CREATED: amount =>
    `Remboursement de ${amount} en cours : Mangopay n'a pas encore donné le résultat. Ne le demandez pas une seconde fois.`,
  SUCCEEDED: amount => `Remboursement de ${amount} effectué.`,
  FAILED: amount => `Mangopay a refusé le remboursement de ${amount}. Rien n'a été rendu.`,
};

type Answered = Exclude<RefundOutcome, { kind: 'failed' }>;

/** Asks for an amount, then for a confirmation that says how much and to whom: the money leaves at once. */
@Component({
  selector: 'app-refund-form',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ReactiveFormsModule, FailureNotice, MoneyPipe, TextField],
  templateUrl: './refund-form.html',
})
export class RefundForm {
  private readonly refundPayment = inject(RefundPayment);
  private readonly injector = inject(Injector);
  readonly record = input.required<PaymentRecord>();
  /** The refunds of this payment may not be the same any more: read them again. */
  readonly changed = output();

  private readonly field = viewChild(TextField);
  private readonly question = viewChild<ElementRef<HTMLElement>>('question');
  private readonly told = viewChild<ElementRef<HTMLElement>>('told');
  protected readonly form = inject(NonNullableFormBuilder).group({ amount: '' });
  protected readonly left = computed(() => leftToRefund(this.record()));
  protected readonly currency = computed(() => this.record().payment.currency);
  private readonly paymentId = computed(() => this.record().payment.id);

  /** The amount to confirm; undefined while it is being typed. */
  protected readonly asked = signal<number | undefined>(undefined);
  protected readonly sending = signal(false);
  protected readonly failure = signal<PaymentsFailure | undefined>(undefined);
  private readonly answer = signal<Answered | undefined>(undefined);
  /** Follows the refund: its result can come while the sentence is on the page. */
  protected readonly outcome = computed(() => {
    const answer = this.answer();
    if (!answer) return undefined;
    const now = this.record().refunds.find(({ id }) => id === answer.refund.id) ?? answer.refund;
    const already = 'Ce remboursement était déjà enregistré : rien de plus ne sera rendu. ';
    const told = TOLD[now.status](money(now.amountInCents, now.currency));
    return `${answer.kind === 'alreadyRecorded' ? already : ''}${told}`;
  });
  /** An earlier refund, from this tab, whose answer never came. */
  protected readonly unanswered = signal<number | undefined>(undefined);
  private readonly problem = signal<RefundProblem | undefined>(undefined);
  protected readonly message = computed(() => {
    const problem = this.problem();
    if (problem !== 'aboveLeft') return amountMessage(problem);
    return `Il reste ${money(this.left(), this.currency())} à rembourser au plus.`;
  });

  constructor() {
    effect(() => {
      const left = this.left();
      const earlier = this.refundPayment.unanswered(this.paymentId());
      this.unanswered.set(earlier);
      this.form.setValue({ amount: typedAmount(earlier !== undefined && earlier <= left ? earlier : left) });
    });
  }

  protected ask(): void {
    const checked = checkRefund(this.form.getRawValue().amount, this.left());
    this.problem.set(checked.ok ? undefined : checked.problem);
    this.answer.set(undefined);
    this.failure.set(undefined);
    if (!checked.ok) return this.field()?.focus();
    this.asked.set(checked.cents);
    this.focusSoon(() => this.question()?.nativeElement);
  }

  /** After a failure without an answer, the refund may exist: the list is read again, and can take the form away. */
  protected cancel(): void {
    if (this.sending()) return;
    const unknown = this.failure() !== undefined;
    this.unanswered.set(this.refundPayment.unanswered(this.paymentId()));
    this.failure.set(undefined);
    this.asked.set(undefined);
    if (unknown) this.changed.emit();
    this.focusSoon(() => (unknown ? this.told()?.nativeElement : this.field()));
  }

  protected async confirm(): Promise<void> {
    const amountInCents = this.asked();
    if (this.sending() || amountInCents === undefined) return;
    this.sending.set(true);
    const { payment, refunds } = this.record();
    const order = { paymentId: payment.id, amountInCents, currency: payment.currency };
    const outcome = await this.refundPayment.execute(order, refunds);
    this.sending.set(false);
    this.show(outcome);
  }

  private show(outcome: RefundOutcome): void {
    this.failure.set(outcome.kind === 'failed' ? outcome.failure : undefined);
    if (outcome.kind === 'failed' && UNKNOWN.includes(outcome.failure.kind)) return;
    this.asked.set(undefined);
    this.unanswered.set(this.refundPayment.unanswered(this.paymentId()));
    if (outcome.kind !== 'failed') this.answer.set(outcome);
    this.focusSoon(() => this.told()?.nativeElement);
    this.changed.emit();
  }

  /** The button that was pressed is gone: the keyboard goes to what has taken its place. */
  private focusSoon(place: () => { focus(): void } | undefined): void {
    afterNextRender(() => place()?.focus(), { injector: this.injector });
  }
}
