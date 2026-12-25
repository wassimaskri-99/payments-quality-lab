import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { StartPayment } from '../application/start-payment';

/**
 * Where Mangopay sends the person back. The address says nothing sure about the payment, anybody can type one: the
 * payment is the one this tab has started, and its result comes from the API.
 */
@Component({
  selector: 'app-payment-return-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterLink],
  template: `
    <h1>Votre paiement</h1>
    @if (paymentId === undefined) {
      <p class="lead">
        Nous ne retrouvons pas de paiement en cours dans cet onglet. S'il a été ouvert ailleurs, revenez-y pour voir le
        résultat avant de payer de nouveau.
      </p>
      <a routerLink="/espace">Voir mes paiements</a>
    }
  `,
})
export class PaymentReturnPage {
  protected readonly paymentId = inject(StartPayment).paymentInProgress();

  constructor() {
    const router = inject(Router);
    // replaceUrl: "back" does not return here
    if (this.paymentId !== undefined) void router.navigate(['/espace/paiements', this.paymentId], { replaceUrl: true });
  }
}
