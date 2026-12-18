import Ajv from 'ajv';
import addFormats from 'ajv-formats';
import { readFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { LANE } from './ports';

const ajv = new Ajv({ allErrors: true });
addFormats(ajv);
const validate = ajv.compile(JSON.parse(readFileSync('contracts/events/payment-event.schema.json', 'utf8')));

/** Errors of an event against contracts/events/payment-event.schema.json ([] = valid). */
export function eventSchemaErrors(event: unknown): string[] {
  return validate(event) ? [] : (validate.errors ?? []).map(e => `${e.instancePath || '/'} ${e.message}`);
}

export const KAFKA_BROKERS = process.env.KAFKA_BROKERS;
export const WORKER = `http://127.0.0.1:${LANE.worker}`;

/** A unique Mangopay-like resource id per test, so tests never deduplicate each other. */
export const newResourceId = (prefix = 'payin_m_') => prefix + randomBytes(8).toString('hex');

/** Query string of a Mangopay webhook call (RessourceId is Mangopay's spelling). */
export function hookUrl(params: { EventType?: string; RessourceId?: string; Date?: string | number }) {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined) q.set(k, String(v));
  return `/hooks/mangopay?${q}`;
}
