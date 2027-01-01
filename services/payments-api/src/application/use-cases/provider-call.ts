import { ApplicationError, type ApplicationErrorCode } from '../application-error.js';
import { ProviderFailure, type ProviderFailureKind } from '../ports/payment-provider.js';

const CODE: Readonly<Record<ProviderFailureKind, ApplicationErrorCode>> = {
  TIMEOUT: 'PROVIDER_TIMEOUT',
  REJECTED: 'PROVIDER_REJECTED',
  UNAVAILABLE: 'PROVIDER_UNAVAILABLE',
};

/** The result of a call to the provider, its failure told as an application error. */
export async function fromProvider<T>(call: Promise<T>): Promise<T> {
  try {
    return await call;
  } catch (e) {
    if (!(e instanceof ProviderFailure)) throw e;
    const { attempts, status } = e;
    const details = { attempts, ...(status === undefined ? {} : { providerStatus: status }) };
    throw new ApplicationError(CODE[e.kind], e.message, details);
  }
}
