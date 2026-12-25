import { ChangeDetectionStrategy, Component, inject, input, signal } from '@angular/core';
import { Router } from '@angular/router';
import { PaymentsFailure } from '../application/payments-gateway';
import { FailureNotice } from './failure-notice';

/** Shown in the place of a page when nobody can tell whether the person is signed in. */
@Component({
  selector: 'app-unavailable-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FailureNotice],
  template: `
    <h1>Un instant…</h1>
    <app-failure-notice attempt="load" [failure]="failure" [busy]="trying()" (retry)="tryAgain()" />
  `,
})
export class UnavailablePage {
  private readonly router = inject(Router);
  /** The page that was asked, from the guard. */
  readonly page = input('/');
  protected readonly failure = new PaymentsFailure('unavailable');
  protected readonly trying = signal(false);

  protected async tryAgain(): Promise<void> {
    this.trying.set(true);
    await this.router.navigateByUrl(this.page(), { replaceUrl: true });
    this.trying.set(false);
  }
}
