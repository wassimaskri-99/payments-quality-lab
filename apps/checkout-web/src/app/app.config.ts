import { type ApplicationConfig, provideBrowserGlobalErrorListeners } from '@angular/core';
import { provideRouter, withComponentInputBinding } from '@angular/router';
import { PaymentsClient } from '@checkout-client/client';
import { FindPayer } from './application/find-payer';
import { RegisterPayer } from './application/register-payer';
import { HttpPaymentsGateway } from './infrastructure/http-payments-gateway';
import { routes } from './app.routes';

// Composition root: the only place that knows the adapters. /api is payments-api, behind the same origin (proxy.conf.mjs).
const gateway = new HttpPaymentsGateway(new PaymentsClient('/api'));

export const appConfig: ApplicationConfig = {
  providers: [
    provideBrowserGlobalErrorListeners(),
    provideRouter(routes, withComponentInputBinding()),
    // one for the whole visit: going back and submitting the same details again finds the same payer
    { provide: RegisterPayer, useFactory: () => new RegisterPayer(gateway, () => crypto.randomUUID()) },
    { provide: FindPayer, useFactory: () => new FindPayer(gateway) },
  ],
};
