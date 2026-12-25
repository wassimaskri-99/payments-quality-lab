import type { Routes } from '@angular/router';
import { goHome, onlyFor, onlySignedOut } from './ui/guards';
import { NotFoundPage } from './ui/not-found-page';
import { SignInPage } from './ui/sign-in-page';
import { SignUpPage } from './ui/sign-up-page';
import { UnavailablePage } from './ui/unavailable-page';

// Each space is loaded when it is opened, by somebody who may: the code of the admin never goes to a user.
export const routes: Routes = [
  { path: '', pathMatch: 'full', canActivate: [goHome], children: [] },
  { path: 'connexion', component: SignInPage, canActivate: [onlySignedOut], title: 'Connexion' },
  { path: 'inscription', component: SignUpPage, canActivate: [onlySignedOut], title: 'Créer un compte' },
  {
    path: 'espace',
    canMatch: [onlyFor('user')],
    loadChildren: () => import('./ui/user.routes').then(({ userRoutes }) => userRoutes),
  },
  {
    path: 'admin',
    canMatch: [onlyFor('admin')],
    loadChildren: () => import('./ui/admin/admin.routes').then(({ adminRoutes }) => adminRoutes),
  },
  // addresses given before the spaces: a person can come back from Mangopay to one of them
  { path: 'paiements/retour', redirectTo: '/espace/paiements/retour' },
  { path: 'paiements/:id', redirectTo: '/espace/paiements/:id' },
  { path: 'payeurs/:id', redirectTo: '/espace/payer' },
  { path: 'indisponible', component: UnavailablePage, title: 'Service indisponible' },
  { path: '**', component: NotFoundPage, title: 'Page introuvable' },
];
