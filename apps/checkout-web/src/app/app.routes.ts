import type { Routes } from '@angular/router';
import { NotFoundPage } from './ui/not-found-page';
import { PayerPage } from './ui/payer-page';
import { PaymentPage } from './ui/payment-page';
import { PaymentReturnPage } from './ui/payment-return-page';
import { RegisterPage } from './ui/register-page';

export const routes: Routes = [
  { path: '', component: RegisterPage, title: 'Vos coordonnées' },
  { path: 'payeurs/:id', component: PayerPage, title: 'Votre dossier' },
  { path: 'paiements/retour', component: PaymentReturnPage, title: 'Votre paiement' },
  { path: 'paiements/:id', component: PaymentPage, title: 'Votre paiement' },
  { path: '**', component: NotFoundPage, title: 'Page introuvable' },
];
