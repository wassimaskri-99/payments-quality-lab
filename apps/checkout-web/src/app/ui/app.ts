import { ChangeDetectionStrategy, Component, type ElementRef, viewChild } from '@angular/core';
import { RouterOutlet } from '@angular/router';

@Component({
  selector: 'app-root',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterOutlet],
  template: `
    <header>Payments Quality Lab</header>
    <main #page tabindex="-1"><router-outlet (activate)="focusPage()" /></main>
    <footer>Environnement de test : aucun paiement réel.</footer>
  `,
})
export class App {
  private readonly page = viewChild.required<ElementRef<HTMLElement>>('page');
  private opened = false;

  /** After a change of page, as a browser does: a screen reader reads the new one. Not when the site opens. */
  protected focusPage(): void {
    if (this.opened) this.page().nativeElement.focus();
    this.opened = true;
  }
}
