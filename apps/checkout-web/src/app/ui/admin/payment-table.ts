import { DatePipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import { RouterLink } from '@angular/router';
import type { PaymentWithPayer } from '../../application/admin-gateway';
import type { LoadedList } from '../loaded';
import { PAYMENT_STATUS } from '../messages';
import { MoneyPipe } from '../money';
import { MoreButton } from '../more-button';

/** Payments of everybody, or of one payer. The roles are written because a narrow screen shows each line as a card. */
@Component({
  selector: 'app-payment-table',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DatePipe, RouterLink, MoneyPipe, MoreButton],
  template: `
    <table role="table">
      <caption class="visually-hidden">
        Paiements, du plus récent au plus ancien
      </caption>
      <thead role="rowgroup">
        <tr role="row">
          <th scope="col" role="columnheader">Paiement</th>
          <th scope="col" role="columnheader">Date</th>
          <th scope="col" role="columnheader">Payeur</th>
          <th scope="col" role="columnheader" class="number">Montant</th>
          <th scope="col" role="columnheader" class="number">Remboursé</th>
          <th scope="col" role="columnheader">Statut</th>
        </tr>
      </thead>
      <tbody role="rowgroup">
        @for (row of of().items(); track row.payment.id) {
          @let payment = row.payment;
          <tr role="row" data-item>
            <td role="cell" data-label="Paiement">
              <a [routerLink]="['/admin/paiements', payment.id]">{{ payment.id }}</a>
            </td>
            <td role="cell" data-label="Date">{{ payment.createdAt | date: 'dd/MM/yyyy HH:mm' : '' : 'fr' }}</td>
            <td role="cell" data-label="Payeur">{{ row.payer.firstName }} {{ row.payer.lastName }}</td>
            <td role="cell" data-label="Montant" class="number">
              {{ payment.amountInCents | money: payment.currency }}
            </td>
            <td role="cell" data-label="Remboursé" class="number">
              {{ payment.refundedInCents ? (payment.refundedInCents | money: payment.currency) : '–' }}
            </td>
            <td role="cell" data-label="Statut">
              <span class="status" [class]="payment.status">{{ status[payment.status] }}</span>
            </td>
          </tr>
        }
      </tbody>
    </table>
    <app-more-button [of]="of()" />
  `,
})
export class PaymentTable {
  readonly of = input.required<LoadedList<PaymentWithPayer>>();
  protected readonly status = PAYMENT_STATUS;
}
