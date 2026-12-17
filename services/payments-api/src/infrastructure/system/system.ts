import { randomBytes } from 'node:crypto';
import type { Clock, IdGenerator } from '../../application/ports/system.js';
import { PayerId } from '../../domain/payer/value-objects.js';

export const systemClock: Clock = { now: () => new Date() };

export const randomIds: IdGenerator = {
  newPayerId: () => PayerId.parse(`usr_${randomBytes(6).toString('hex')}`),
};
