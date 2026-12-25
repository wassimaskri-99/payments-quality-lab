import { registerLocaleData } from '@angular/common';
import french from '@angular/common/locales/fr';
import { type ApplicationConfig, inject, Injector, provideBrowserGlobalErrorListeners } from '@angular/core';
import { provideRouter, withComponentInputBinding } from '@angular/router';
import { PaymentsClient } from '@checkout-client/client';
import { ListPayers, ReadDashboard, ReadPaymentRecord, SearchPayments } from './application/admin-reads';
import { ChangePassword } from './application/change-password';
import { CollectPayments } from './application/collect-payments';
import { FindPayer } from './application/find-payer';
import { FollowPayment } from './application/follow-payment';
import { ListMyPayments, ReadReceipt } from './application/my-payments';
import { RefundPayment } from './application/refund-payment';
import { ReadSession, SignIn, SignOut } from './application/sessions';
import { SignUp } from './application/sign-up';
import { StartPayment } from './application/start-payment';
import { TabMemory } from './application/tab-memory';
import { routes } from './app.routes';
import { ApiCalls } from './infrastructure/api-calls';
import { BroadcastOtherTabs } from './infrastructure/broadcast-other-tabs';
import { HttpAccountsGateway } from './infrastructure/http-accounts-gateway';
import { HttpAdminGateway } from './infrastructure/http-admin-gateway';
import { HttpPaymentsGateway } from './infrastructure/http-payments-gateway';
import { SessionPaymentAttempts, SessionRefundIntentions, SessionTabOwner } from './infrastructure/tab-storage';
import { CurrentSession, OTHER_TABS } from './ui/current-session';

// Composition root: the only place that knows the adapters. /api is payments-api, behind the same origin (proxy.conf.mjs).
const client = new PaymentsClient('/api');
const accounts = new HttpAccountsGateway(client);
const attempts = new SessionPaymentAttempts();
const intentions = new SessionRefundIntentions();
const memory = new TabMemory(new SessionTabOwner(), attempts, intentions);
const newKey = () => crypto.randomUUID();
const wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

/** A session that is over sends the person to the sign-in, whatever the page and the call. */
function apiCalls(): ApiCalls {
  const injector = inject(Injector); // asked when it happens: CurrentSession needs the router
  return new ApiCalls(() => injector.get(CurrentSession).isOver());
}
const payments = () => new HttpPaymentsGateway(client, apiCalls());
const admin = () => new HttpAdminGateway(client, apiCalls());

registerLocaleData(french);

export const appConfig: ApplicationConfig = {
  providers: [
    provideBrowserGlobalErrorListeners(),
    provideRouter(routes, withComponentInputBinding()),
    { provide: TabMemory, useValue: memory },
    { provide: OTHER_TABS, useFactory: () => new BroadcastOtherTabs() },
    { provide: SignIn, useFactory: () => new SignIn(accounts, memory) },
    { provide: SignOut, useFactory: () => new SignOut(accounts, memory) },
    { provide: ReadSession, useFactory: () => new ReadSession(accounts, memory) },
    { provide: ChangePassword, useFactory: () => new ChangePassword(new HttpAccountsGateway(client, apiCalls())) },
    // one for the whole visit: going back and submitting the same details again finds the same account
    { provide: SignUp, useFactory: () => new SignUp(accounts, newKey) },
    { provide: FindPayer, useFactory: () => new FindPayer(payments()) },
    { provide: ListMyPayments, useFactory: () => new ListMyPayments(payments()) },
    { provide: ReadReceipt, useFactory: () => new ReadReceipt(payments()) },
    {
      provide: StartPayment,
      useFactory: () => new StartPayment(payments(), attempts, newKey, `${location.origin}/espace/paiements/retour`),
    },
    { provide: FollowPayment, useFactory: () => new FollowPayment(payments(), attempts, wait) },
    { provide: SearchPayments, useFactory: () => new SearchPayments(admin()) },
    { provide: CollectPayments, useFactory: () => new CollectPayments(admin()) },
    { provide: ReadPaymentRecord, useFactory: () => new ReadPaymentRecord(admin()) },
    { provide: ListPayers, useFactory: () => new ListPayers(admin()) },
    { provide: ReadDashboard, useFactory: () => new ReadDashboard(admin(), () => new Date()) },
    { provide: RefundPayment, useFactory: () => new RefundPayment(admin(), intentions, newKey) },
  ],
};
