import { CurrencyPipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, DestroyRef, effect, inject, input, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { FollowPayment, type PaymentView } from '../application/follow-payment';
import { FailureNotice } from './failure-notice';
import { declineReason } from './messages';

@Component({
  selector: 'app-payment-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CurrencyPipe, RouterLink, FailureNotice],
  templateUrl: './payment-page.html',
})
export class PaymentPage {
  private readonly followPayment = inject(FollowPayment);
  private closed = false;
  /** From the address of the page: /paiements/:id */
  readonly id = input.required<string>();
  protected readonly view = signal<PaymentView | undefined>(undefined);
  protected readonly loading = signal(false);
  protected readonly declineReason = declineReason;

  constructor() {
    inject(DestroyRef).onDestroy(() => (this.closed = true));
    effect(() => void this.follow(this.id()));
  }

  protected async follow(id: string): Promise<void> {
    this.loading.set(true);
    for await (const view of this.followPayment.execute(id)) {
      if (this.closed || id !== this.id()) return; // nobody is looking at this payment any more
      this.view.set(view);
    }
    this.loading.set(false);
  }
}
