import {
  afterRenderEffect,
  ChangeDetectionStrategy,
  Component,
  computed,
  type ElementRef,
  input,
  output,
  viewChild,
} from '@angular/core';
import type { PaymentsFailure } from '../application/payments-gateway';
import { type Attempt, failureNotice } from './messages';

@Component({
  selector: 'app-failure-notice',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div #box class="notice" role="alert" tabindex="-1">
      <h2>{{ notice().title }}</h2>
      <p>{{ notice().text }}</p>
      @if (failure().details.reference; as reference) {
        <p class="reference">
          Référence pour l'assistance : <code>{{ reference }}</code>
        </p>
      }
      @if (notice().canRetry) {
        <button type="button" class="secondary" [attr.aria-disabled]="busy()" (click)="tryAgain()">Réessayer</button>
      }
      <ng-content />
    </div>
  `,
})
export class FailureNotice {
  readonly failure = input.required<PaymentsFailure>();
  readonly attempt = input.required<Attempt>();
  readonly busy = input(false);
  readonly retry = output();
  protected readonly notice = computed(() => failureNotice(this.failure(), this.attempt()));
  private readonly box = viewChild.required<ElementRef<HTMLElement>>('box');
  private retried = false;

  constructor() {
    // the button that had the focus is gone: the keyboard must not start again from the top of the page
    afterRenderEffect(() => {
      if (!this.notice().canRetry && this.retried) this.box().nativeElement.focus();
    });
  }

  /** `aria-disabled` and not `disabled` while it runs: a disabled button loses the focus. */
  protected tryAgain(): void {
    if (this.busy()) return;
    this.retried = true;
    this.retry.emit();
  }
}
