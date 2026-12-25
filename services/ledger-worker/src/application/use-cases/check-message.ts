import type { EventValidator, IncomingMessage, ValidationResult } from '../ports/ports.js';

/** What makes a message acceptable before the ledger is asked: JSON, the schema, and the key of its resource. */
export function checkMessage(
  { key, value }: Pick<IncomingMessage, 'key' | 'value'>,
  validator: EventValidator,
): ValidationResult {
  let json: unknown;
  try {
    json = JSON.parse(value ?? '');
  } catch {
    return { ok: false, reason: 'invalid JSON' };
  }
  const result = validator.validate(json);
  if (result.ok && key !== result.event.resourceId) {
    return { ok: false, reason: 'message key must equal resourceId' };
  }
  return result;
}
