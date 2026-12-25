import type { Routes } from '@angular/router';
import { HistoryPage } from './history-page';
import { PayPage } from './pay-page';
import { PaymentPage } from './payment-page';
import { PaymentReturnPage } from './payment-return-page';
import { ProfilePage } from './profile-page';
import { ReceiptPage } from './receipt-page';

/** /espace: what a person sees and does with their own payments. */
export const userRoutes: Routes = [
  { path: '', component: HistoryPage, title: 'Mes paiements' },
  { path: 'payer', component: PayPage, title: 'Payer par carte' },
  { path: 'profil', component: ProfilePage, title: 'Mon profil' },
  { path: 'paiements/retour', component: PaymentReturnPage, title: 'Votre paiement' },
  { path: 'paiements/:id', component: PaymentPage, title: 'Votre paiement' },
  { path: 'paiements/:id/recu', component: ReceiptPage, title: 'Reçu de paiement' },
];
