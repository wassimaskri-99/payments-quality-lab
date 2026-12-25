import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  DOCUMENT,
  EnvironmentInjector,
  inject,
  input,
} from '@angular/core';
import { FailureNotice } from './failure-notice';
import type { LoadedList } from './loaded';

/** Under a list: adds its next page, then puts the keyboard on the first new line. Lines carry `data-item`. */
@Component({
  selector: 'app-more-button',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FailureNotice],
  template: `
    @let list = of();
    @if (list.moreFailure(); as failed) {
      <app-failure-notice attempt="load" [failure]="failed" [busy]="list.loadingMore()" (retry)="more()" />
    } @else if (list.hasMore()) {
      <button type="button" class="secondary" [attr.aria-disabled]="list.loadingMore()" (click)="more()">
        {{ list.loadingMore() ? 'Chargement…' : 'Afficher la suite' }}
      </button>
    }
  `,
})
export class MoreButton {
  private readonly document = inject(DOCUMENT);
  private readonly injector = inject(EnvironmentInjector);
  readonly of = input.required<LoadedList<unknown>>();

  protected async more(): Promise<void> {
    const position = await this.of().more();
    if (position === undefined) return;
    afterNextRender(
      () => this.document.querySelectorAll<HTMLElement>('main [data-item]')[position]?.querySelector('a')?.focus(),
      { injector: this.injector },
    );
  }
}
