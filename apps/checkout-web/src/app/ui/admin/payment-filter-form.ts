import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  type ElementRef,
  inject,
  input,
  output,
  signal,
  viewChild,
  viewChildren,
} from '@angular/core';
import { NonNullableFormBuilder, ReactiveFormsModule } from '@angular/forms';
import { CURRENCIES } from '../../domain/payment';
import { checkFilters, type FilterCheck, type FilterName, type PaymentFilters } from '../../domain/payment-filters';
import { PAYER_ID_PROBLEM, PAYMENT_STATUS, REFUND_STATUS } from '../messages';
import { TextField } from '../text-field';
import { typedFilters } from './filter-address';

const PROBLEM: Readonly<Partial<Record<FilterName, string>>> = {
  id: 'Un numéro ne contient que des lettres, des chiffres, « - » et « _ ».',
  payerId: PAYER_ID_PROBLEM,
  minInCents: 'Exemple : 25,00',
  maxInCents: 'Exemple : 25,00',
  fromDay: "Cette date n'existe pas.",
  toDay: "Cette date n'existe pas.",
};
const ORDER: Readonly<Partial<Record<FilterName, string>>> = {
  maxInCents: 'Le maximum est plus petit que le minimum.',
  toDay: 'La fin est avant le début.',
};
interface Field {
  readonly name: FilterName;
  readonly label: string;
  readonly type: 'text' | 'date';
  readonly inputmode?: 'decimal';
}
const FIELDS: readonly Field[] = [
  { name: 'id', label: 'Numéro (pay_… ou Mangopay)', type: 'text' },
  { name: 'payerId', label: 'Numéro de payeur', type: 'text' },
  { name: 'minInCents', label: 'Montant minimum', type: 'text', inputmode: 'decimal' },
  { name: 'maxInCents', label: 'Montant maximum', type: 'text', inputmode: 'decimal' },
  { name: 'fromDay', label: 'Du', type: 'date' },
  { name: 'toDay', label: 'Au', type: 'date' },
];

@Component({
  selector: 'app-payment-filter-form',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ReactiveFormsModule, TextField],
  templateUrl: './payment-filter-form.html',
})
export class PaymentFilterForm {
  readonly filters = input.required<PaymentFilters>();
  readonly apply = output<PaymentFilters>();
  private readonly inputs = viewChildren(TextField);
  private readonly toggle = viewChild.required<ElementRef<HTMLButtonElement>>('toggle');
  /** On a narrow screen only: the filters are longer than the screen, and the payments come after them. */
  protected readonly opened = signal(false);
  protected readonly active = computed(() => Object.keys(this.filters()).length);
  protected readonly form = inject(NonNullableFormBuilder).group(typedFilters({}));
  protected readonly fields = FIELDS;
  protected readonly choices = [
    { name: 'status', label: 'Statut', options: Object.entries(PAYMENT_STATUS) },
    { name: 'refundStatus', label: 'Remboursement', options: Object.entries(REFUND_STATUS) },
    { name: 'currency', label: 'Devise', options: CURRENCIES.map(currency => [currency, currency] as const) },
  ] as const;
  private readonly problems = signal<FilterCheck['problems']>({});
  protected readonly messages = computed(() => {
    const told = Object.entries(this.problems()) as [FilterName, 'invalid' | 'order'][];
    return Object.fromEntries(
      told.map(([name, problem]) => [name, problem === 'order' ? ORDER[name] : PROBLEM[name]]),
    ) as Partial<Record<FilterName, string>>;
  });

  constructor() {
    // the address rules: "back", or a link of the dashboard, changes the form too
    effect(() => {
      this.form.setValue(typedFilters(this.filters()));
      this.problems.set({});
    });
  }

  protected submit(): void {
    const { filters, problems } = checkFilters(this.form.getRawValue());
    this.problems.set(problems);
    const wrong = FIELDS.findIndex(({ name }) => problems[name] !== undefined);
    if (wrong !== -1) return this.inputs()[wrong]?.focus();
    this.apply.emit(filters);
    this.opened.set(false);
    // on a narrow screen the button that was pressed is folded away; on a wide one, this one cannot be seen nor focused
    this.toggle().nativeElement.focus();
  }

  protected clear(): void {
    this.form.reset();
    this.submit();
  }
}
