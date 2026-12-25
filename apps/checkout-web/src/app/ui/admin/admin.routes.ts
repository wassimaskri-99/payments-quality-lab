import type { Routes } from '@angular/router';
import { PayerPage } from './payer-page';
import { PayersPage } from './payers-page';
import { PaymentsPage } from './payments-page';

/** /admin: the payments and the payers of everybody. */
export const adminRoutes: Routes = [
  { path: 'paiements', component: PaymentsPage, title: 'Paiements' },
  { path: 'payeurs', component: PayersPage, title: 'Payeurs' },
  { path: 'payeurs/:id', component: PayerPage, title: 'Payeur' },
];
