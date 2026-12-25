import { DatePipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, DestroyRef, effect, inject, input, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { FollowPayment, type PaymentView } from '../application/follow-payment';
import { FailureNotice } from './failure-notice';
import { focusKeeper } from './keep-focus';
import { declineReason } from './messages';
import { MoneyPipe } from './money';

@Component({
  selector: 'app-payment-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DatePipe, RouterLink, FailureNotice, MoneyPipe],
  templateUrl: './payment-page.html',
})
export class PaymentPage {
  private readonly followPayment = inject(FollowPayment);
  private readonly keepFocus = focusKeeper();
  private closed = false;
  /** The person has pressed a button, and has not seen its first answer yet. */
  private asked = false;
  /** From the address of the page: /espace/paiements/:id */
  readonly id = input.required<string>();
  protected readonly view = signal<PaymentView | undefined>(undefined);
  protected readonly loading = signal(false);
  protected readonly declineReason = declineReason;

  constructor() {
    inject(DestroyRef).onDestroy(() => (this.closed = true));
    effect(() => void this.follow(this.id()));
  }

  protected async followAgain(): Promise<void> {
    if (this.loading()) return;
    this.asked = true;
    await this.follow(this.id());
  }

  private async follow(id: string): Promise<void> {
    this.loading.set(true);
    for await (const view of this.followPayment.execute(id)) {
      if (this.closed || id !== this.id()) return; // nobody is looking at this payment any more
      this.view.set(view);
      if (this.asked) this.keepFocus();
      this.asked = false;
    }
    this.loading.set(false);
  }
}
