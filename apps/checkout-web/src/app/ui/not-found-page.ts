import { ChangeDetectionStrategy, Component } from '@angular/core';
import { RouterLink } from '@angular/router';

@Component({
  selector: 'app-not-found-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterLink],
  template: `
    <h1>Cette page n'existe pas</h1>
    <a routerLink="/">Revenir à l'accueil</a>
  `,
})
export class NotFoundPage {}
