import { ChangeDetectionStrategy, Component, effect, inject, input, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { FindPayer, type PayerLookup } from '../application/find-payer';
import { FailureNotice } from './failure-notice';
import { focusKeeper } from './keep-focus';
import { PayForm } from './pay-form';

@Component({
  selector: 'app-payer-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterLink, FailureNotice, PayForm],
  templateUrl: './payer-page.html',
})
export class PayerPage {
  private readonly findPayer = inject(FindPayer);
  private readonly keepFocus = focusKeeper();
  /** From the address of the page: /payeurs/:id */
  readonly id = input.required<string>();
  protected readonly lookup = signal<PayerLookup | undefined>(undefined);
  protected readonly loading = signal(false);

  constructor() {
    effect(() => {
      const id = this.id();
      this.lookup.set(undefined); // the form of another payer goes away at once, with the answers it waits for
      void this.load(id);
    });
  }

  protected async retry(): Promise<void> {
    await this.load(this.id());
    this.keepFocus();
  }

  private async load(id: string): Promise<void> {
    this.loading.set(true);
    const result = await this.findPayer.execute(id);
    if (id !== this.id()) return; // the person has moved on to another payer
    this.lookup.set(result);
    this.loading.set(false);
  }
}
