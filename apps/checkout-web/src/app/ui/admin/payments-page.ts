import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router } from '@angular/router';
import { SearchPayments } from '../../application/admin-reads';
import type { PaymentFilters } from '../../domain/payment-filters';
import { FailureNotice } from '../failure-notice';
import { loadedList } from '../loaded';
import { ExportButton } from './export-button';
import { fromAddress, toAddress } from './filter-address';
import { PaymentFilterForm } from './payment-filter-form';
import { PaymentTable } from './payment-table';

@Component({
  selector: 'app-payments-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ExportButton, FailureNotice, PaymentFilterForm, PaymentTable],
  template: `
    <h1>Paiements</h1>
    <app-payment-filter-form [filters]="filters()" (apply)="search($event)" />
    @let result = payments.result();
    <p class="visually-hidden" role="status">{{ summary() }}</p>
    @if (result?.kind === 'failed') {
      <app-failure-notice
        attempt="load"
        [failure]="result.failure"
        [busy]="payments.loading()"
        (retry)="payments.retry()"
      />
    } @else if (!result) {
      <p>Chargement des paiements…</p>
    } @else if (payments.items().length === 0) {
      <p class="lead">Aucun paiement ne correspond à ces filtres.</p>
    } @else {
      <app-export-button [filters]="filters()" />
      <app-payment-table [of]="payments" />
    }
  `,
})
export class PaymentsPage {
  private readonly searchPayments = inject(SearchPayments);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  private readonly query = toSignal(this.route.queryParams, { initialValue: {} });
  protected readonly filters = computed(() => fromAddress(this.query()));
  protected readonly payments = loadedList(after => this.searchPayments.execute(this.filters(), after));
  /** Told after each search: the list changes far from the button that was pressed. */
  protected readonly summary = computed(() => {
    const result = this.payments.result();
    if (!result) return 'Chargement des paiements…';
    if (result.kind === 'failed') return '';
    const count = this.payments.items().length;
    if (count === 0) return 'Aucun paiement trouvé.';
    return `${count} paiement${count > 1 ? 's' : ''} affiché${count > 1 ? 's' : ''}.`;
  });

  /** The same filters again: a new reading, because the address does not change. */
  protected async search(filters: PaymentFilters): Promise<void> {
    const before = this.router.url;
    await this.router.navigate([], { relativeTo: this.route, queryParams: toAddress(filters) });
    if (this.router.url === before) await this.payments.refresh();
  }
}
