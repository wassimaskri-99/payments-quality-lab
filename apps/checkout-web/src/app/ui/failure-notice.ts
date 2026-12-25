import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';
import type { PaymentsFailure } from '../application/payments-gateway';
import { type Attempt, failureNotice } from './messages';

@Component({
  selector: 'app-failure-notice',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="notice" role="alert">
      <h2>{{ notice().title }}</h2>
      <p>{{ notice().text }}</p>
      @if (failure().details.reference; as reference) {
        <p class="reference">
          Référence pour l'assistance : <code>{{ reference }}</code>
        </p>
      }
      @if (notice().canRetry) {
        <button type="button" class="secondary" [disabled]="busy()" (click)="retry.emit()">Réessayer</button>
      }
    </div>
  `,
})
export class FailureNotice {
  readonly failure = input.required<PaymentsFailure>();
  readonly attempt = input.required<Attempt>();
  readonly busy = input(false);
  readonly retry = output();
  protected readonly notice = computed(() => failureNotice(this.failure(), this.attempt()));
}
