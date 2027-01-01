import { ApplicationError } from '../application-error.js';

/** Not accepted, so that the notification comes again. */
export const unconfirmed = () =>
  new ApplicationError('PROVIDER_UNAVAILABLE', 'The provider does not confirm this result yet');
