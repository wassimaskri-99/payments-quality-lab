import { DOCUMENT } from '@angular/common';
import { ChangeDetectionStrategy, Component, inject, input, signal } from '@angular/core';
import { CollectPayments, MOST_COLLECTED } from '../../application/collect-payments';
import type { PaymentsFailure } from '../../application/payments-gateway';
import { dayOf, type PaymentFilters } from '../../domain/payment-filters';
import { FailureNotice } from '../failure-notice';
import { paymentsCsv } from './payments-csv';

/** The payments of a search, all the pages, in a file for a spreadsheet. */
@Component({
  selector: 'app-export-button',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FailureNotice],
  template: `
    @if (failure(); as failed) {
      <app-failure-notice attempt="load" [failure]="failed" [busy]="working()" (retry)="export()" />
    }
    <div class="actions">
      <button type="button" class="secondary" [attr.aria-disabled]="working()" (click)="export()">
        {{ working() ? 'Préparation du fichier…' : 'Exporter en CSV' }}
      </button>
      <span class="quiet" aria-live="polite">{{ told() }}</span>
    </div>
  `,
})
export class ExportButton {
  private readonly collectPayments = inject(CollectPayments);
  private readonly document = inject(DOCUMENT);
  readonly filters = input.required<PaymentFilters>();
  protected readonly working = signal(false);
  protected readonly failure = signal<PaymentsFailure | undefined>(undefined);
  protected readonly told = signal('');

  protected async export(): Promise<void> {
    if (this.working()) return;
    this.working.set(true);
    this.told.set('');
    const result = await this.collectPayments.execute(this.filters());
    this.working.set(false);
    this.failure.set(result.kind === 'failed' ? result.failure : undefined);
    if (result.kind === 'failed') return;
    const { items, complete } = result.value;
    this.save(`paiements-${dayOf(new Date())}.csv`, paymentsCsv(items));
    const count = `${items.length} paiement${items.length > 1 ? 's' : ''} dans le fichier, avec noms et e-mails.`;
    const cut = `Seulement les ${MOST_COLLECTED} plus récents sont dans le fichier : ajoutez un filtre pour les autres.`;
    this.told.set(complete ? count : cut);
  }

  private save(name: string, content: string): void {
    const address = URL.createObjectURL(new Blob([content], { type: 'text/csv;charset=utf-8' }));
    const link = this.document.createElement('a');
    link.href = address;
    link.download = name;
    link.click();
    URL.revokeObjectURL(address);
  }
}
