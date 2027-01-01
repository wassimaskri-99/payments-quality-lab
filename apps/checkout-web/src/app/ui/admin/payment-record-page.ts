import { DatePipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, inject, input } from '@angular/core';
import { RouterLink } from '@angular/router';
import { ReadPaymentRecord } from '../../application/admin-reads';
import { FailureNotice } from '../failure-notice';
import { loaded } from '../loaded';
import { PAYMENT_STATUS, REFUND_STATUS } from '../messages';
import { MoneyPipe } from '../money';
import { RefundForm } from './refund-form';

@Component({
  selector: 'app-payment-record-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DatePipe, RouterLink, FailureNotice, MoneyPipe, RefundForm],
  templateUrl: './payment-record-page.html',
})
export class PaymentRecordPage {
  private readonly readRecord = inject(ReadPaymentRecord);
  /** From the address of the page: /admin/paiements/:id */
  readonly id = input.required<string>();
  protected readonly record = loaded(() => this.readRecord.execute(this.id()));
  protected readonly status = PAYMENT_STATUS;
  protected readonly refundStatus = REFUND_STATUS;
}
