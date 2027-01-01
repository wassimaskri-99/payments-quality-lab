import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { AjvEventValidator } from '../infrastructure/ajv-event-validator.js';

const SCHEMA_PATH = resolve(__dirname, '../../../../contracts/events/payment-event.schema.json');

/** The schema of the contract: the same for the worker and for the replay of what it rejected. */
export const createEventValidator = () =>
  new AjvEventValidator(JSON.parse(readFileSync(SCHEMA_PATH, 'utf8')) as object);
