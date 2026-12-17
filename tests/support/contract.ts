import Ajv from 'ajv';
import addFormats from 'ajv-formats';
import { readFileSync } from 'node:fs';
import yaml from 'js-yaml';

// Loads contracts/payments-api.yaml once and validates any payload against a named schema.
const spec = yaml.load(readFileSync('contracts/payments-api.yaml', 'utf8')) as object;
const ajv = new Ajv({ strict: false, allErrors: true });
addFormats(ajv);
ajv.addSchema(spec, 'payments-api');

export function validateAgainst(schemaName: string, payload: unknown): string[] {
  const validate = ajv.getSchema(`payments-api#/components/schemas/${schemaName}`);
  if (!validate) throw new Error(`Schema ${schemaName} not found in contract`);
  return validate(payload) ? [] : (validate.errors ?? []).map(e => `${e.instancePath || '/'} ${e.message}`);
}
