import { DatePipe, DOCUMENT } from '@angular/common';
import { ChangeDetectionStrategy, Component, inject, input } from '@angular/core';
import { RouterLink } from '@angular/router';
import { ReadReceipt } from '../application/my-payments';
import { FailureNotice } from './failure-notice';
import { loaded } from './loaded';
import { MoneyPipe } from './money';

/** To print or to keep as a PDF with the browser. Only for a payment that succeeded. */
@Component({
  selector: 'app-receipt-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DatePipe, RouterLink, FailureNotice, MoneyPipe],
  templateUrl: './receipt-page.html',
})
export class ReceiptPage {
  private readonly readReceipt = inject(ReadReceipt);
  private readonly document = inject(DOCUMENT);
  /** From the address of the page: /espace/paiements/:id/recu */
  readonly id = input.required<string>();
  protected readonly receipt = loaded(() => this.readReceipt.execute(this.id()));

  protected print(): void {
    this.document.defaultView?.print();
  }
}
