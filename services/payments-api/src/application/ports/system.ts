import type { PayerId } from '../../domain/payer/value-objects.js';

export interface Clock {
  now(): Date;
}

export interface IdGenerator {
  newPayerId(): PayerId;
}
