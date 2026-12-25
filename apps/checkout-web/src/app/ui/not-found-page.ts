import { ChangeDetectionStrategy, Component } from '@angular/core';
import { RouterLink } from '@angular/router';

@Component({
  selector: 'app-not-found-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterLink],
  template: `
    <h1>Cette page n'existe pas</h1>
    <a routerLink="/">Saisir mes coordonnées</a>
  `,
})
export class NotFoundPage {}
