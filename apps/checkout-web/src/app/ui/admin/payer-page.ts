import { DatePipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, inject, input } from '@angular/core';
import { RouterLink } from '@angular/router';
import { SearchPayments } from '../../application/admin-reads';
import { FindPayer } from '../../application/find-payer';
import { FailureNotice } from '../failure-notice';
import { loaded, loadedList } from '../loaded';
import { PaymentTable } from './payment-table';

@Component({
  selector: 'app-payer-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DatePipe, RouterLink, FailureNotice, PaymentTable],
  templateUrl: './payer-page.html',
})
export class PayerPage {
  private readonly findPayer = inject(FindPayer);
  private readonly searchPayments = inject(SearchPayments);
  /** From the address of the page: /admin/payeurs/:id */
  readonly id = input.required<string>();
  protected readonly payer = loaded(() => this.findPayer.execute(this.id()));
  protected readonly payments = loadedList(after => this.searchPayments.execute({ payerId: this.id() }, after));
}
