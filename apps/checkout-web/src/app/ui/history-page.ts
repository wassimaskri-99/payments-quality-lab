import { DatePipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { ListMyPayments } from '../application/my-payments';
import { type Status, STATUSES } from '../domain/payment';
import { FailureNotice } from './failure-notice';
import { loadedList } from './loaded';
import { PAYMENT_STATUS } from './messages';
import { MoneyPipe } from './money';
import { MoreButton } from './more-button';

const CHOICES: readonly { readonly status: Status | null; readonly label: string }[] = [
  { status: null, label: 'Tous' },
  { status: 'SUCCEEDED', label: 'Payés' },
  { status: 'CREATED', label: 'En attente' },
  { status: 'FAILED', label: 'Échoués' },
];

@Component({
  selector: 'app-history-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DatePipe, RouterLink, FailureNotice, MoneyPipe, MoreButton],
  templateUrl: './history-page.html',
})
export class HistoryPage {
  private readonly listMyPayments = inject(ListMyPayments);
  /** From the address: ?statut=FAILED. Anything else is no filter. */
  readonly statut = input<string>();
  protected readonly choices = CHOICES;
  protected readonly chosen = computed(() => STATUSES.find(status => status === this.statut()) ?? null);
  protected readonly payments = loadedList(after => this.listMyPayments.execute(this.chosen() ?? undefined, after));
  /** Somebody who has never paid has nothing to choose from. Then it stays, also while another list is on its way. */
  protected readonly choosing = signal(false);
  protected readonly status = PAYMENT_STATUS;

  constructor() {
    effect(() => {
      if (this.chosen() !== null || this.payments.items().length > 0) this.choosing.set(true);
    });
  }
}
