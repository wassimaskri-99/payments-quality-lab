import { ChangeDetectionStrategy, Component } from '@angular/core';
import { RouterOutlet } from '@angular/router';

@Component({
  selector: 'app-root',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterOutlet],
  template: `
    <header>Payments Quality Lab</header>
    <main><router-outlet /></main>
    <footer>Environnement de test : aucun paiement réel.</footer>
  `,
})
export class App {}
