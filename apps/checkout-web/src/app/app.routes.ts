import type { Routes } from '@angular/router';
import { NotFoundPage } from './ui/not-found-page';
import { PayerPage } from './ui/payer-page';
import { RegisterPage } from './ui/register-page';

export const routes: Routes = [
  { path: '', component: RegisterPage, title: 'Vos coordonnées' },
  { path: 'payeurs/:id', component: PayerPage, title: 'Votre dossier' },
  { path: '**', component: NotFoundPage, title: 'Page introuvable' },
];
