import type { Routes } from '@angular/router';
import { DashboardPage } from './dashboard-page';
import { PayerPage } from './payer-page';
import { PayersPage } from './payers-page';
import { PaymentRecordPage } from './payment-record-page';
import { PaymentsPage } from './payments-page';

/** /admin: the payments and the payers of everybody. */
export const adminRoutes: Routes = [
  { path: '', component: DashboardPage, title: 'Tableau de bord' },
  { path: 'paiements', component: PaymentsPage, title: 'Paiements' },
  { path: 'paiements/:id', component: PaymentRecordPage, title: 'Paiement' },
  { path: 'payeurs', component: PayersPage, title: 'Payeurs' },
  { path: 'payeurs/:id', component: PayerPage, title: 'Payeur' },
];
