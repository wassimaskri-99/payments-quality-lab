import { DatePipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal, viewChild } from '@angular/core';
import { NonNullableFormBuilder, ReactiveFormsModule } from '@angular/forms';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { ListPayers } from '../../application/admin-reads';
import { checkFilters } from '../../domain/payment-filters';
import { FailureNotice } from '../failure-notice';
import { loadedList } from '../loaded';
import { PAYER_ID_PROBLEM } from '../messages';
import { MoreButton } from '../more-button';
import { TextField } from '../text-field';

/** No search by name or e-mail: it would be written in an address, and in the logs of every proxy. */
@Component({
  selector: 'app-payers-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DatePipe, ReactiveFormsModule, RouterLink, FailureNotice, MoreButton, TextField],
  templateUrl: './payers-page.html',
})
export class PayersPage {
  private readonly listPayers = inject(ListPayers);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  private readonly field = viewChild.required(TextField);
  /** From the address: ?numero=usr_… */
  readonly numero = input<string>();
  private readonly payerId = computed(() => checkFilters({ payerId: this.numero() ?? '' }).filters.payerId);
  protected readonly form = inject(NonNullableFormBuilder).group({ numero: '' });
  protected readonly payers = loadedList(after => this.listPayers.execute(this.payerId(), after));
  protected readonly problem = signal<string | undefined>(undefined);

  constructor() {
    effect(() => this.form.setValue({ numero: this.payerId() ?? '' }));
  }

  protected search(): void {
    const { filters, problems } = checkFilters({ payerId: this.form.getRawValue().numero });
    this.problem.set(problems.payerId && PAYER_ID_PROBLEM);
    if (problems.payerId) return this.field().focus();
    void this.router.navigate([], { relativeTo: this.route, queryParams: { numero: filters.payerId } });
  }
}
