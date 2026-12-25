import { registerLocaleData } from '@angular/common';
import french from '@angular/common/locales/fr';
import { type ApplicationConfig, provideBrowserGlobalErrorListeners } from '@angular/core';
import { provideRouter, withComponentInputBinding } from '@angular/router';
import { PaymentsClient } from '@checkout-client/client';
import { FollowPayment } from './application/follow-payment';
import { FindPayer } from './application/find-payer';
import { RegisterPayer } from './application/register-payer';
import { StartPayment } from './application/start-payment';
import { HttpPaymentsGateway } from './infrastructure/http-payments-gateway';
import { SessionPaymentAttempts } from './infrastructure/session-payment-attempts';
import { routes } from './app.routes';

// Composition root: the only place that knows the adapters. /api is payments-api, behind the same origin (proxy.conf.mjs).
const gateway = new HttpPaymentsGateway(new PaymentsClient('/api'));
const attempts = new SessionPaymentAttempts();
const newKey = () => crypto.randomUUID();
const wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

registerLocaleData(french);

export const appConfig: ApplicationConfig = {
  providers: [
    provideBrowserGlobalErrorListeners(),
    provideRouter(routes, withComponentInputBinding()),
    // one for the whole visit: going back and submitting the same details again finds the same payer
    { provide: RegisterPayer, useFactory: () => new RegisterPayer(gateway, newKey) },
    { provide: FindPayer, useFactory: () => new FindPayer(gateway) },
    {
      provide: StartPayment,
      useFactory: () => new StartPayment(gateway, attempts, newKey, `${location.origin}/paiements/retour`),
    },
    { provide: FollowPayment, useFactory: () => new FollowPayment(gateway, attempts, wait) },
  ],
};
