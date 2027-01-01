import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { CurrentSession } from './current-session';
import { PayForm } from './pay-form';

@Component({
  selector: 'app-pay-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [PayForm],
  template: `
    <h1>Payer par carte</h1>
    @if (payerId(); as id) {
      <app-pay-form [payerId]="id" />
    }
  `,
})
export class PayPage {
  private readonly session = inject(CurrentSession).session;
  protected readonly payerId = computed(() => {
    const session = this.session();
    return session?.role === 'user' ? session.payerId : undefined;
  });
}
