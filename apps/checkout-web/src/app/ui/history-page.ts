import { DatePipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { RouterLink } from '@angular/router';
import { ListMyPayments } from '../application/my-payments';
import { FailureNotice } from './failure-notice';
import { loadedList } from './loaded';
import { PAYMENT_STATUS } from './messages';
import { MoneyPipe } from './money';
import { MoreButton } from './more-button';

@Component({
  selector: 'app-history-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DatePipe, RouterLink, FailureNotice, MoneyPipe, MoreButton],
  templateUrl: './history-page.html',
})
export class HistoryPage {
  private readonly listMyPayments = inject(ListMyPayments);
  protected readonly payments = loadedList(after => this.listMyPayments.execute(after));
  protected readonly status = PAYMENT_STATUS;
}
