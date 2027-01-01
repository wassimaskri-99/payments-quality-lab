import type { DeadLetterReason } from '../ports/metrics.js';
import type { EventValidator, IncomingMessage, ValidationResult } from '../ports/ports.js';

/** A refusal with its words, for the operator, and its kind, for the metrics. */
type CheckedMessage =
  | Extract<ValidationResult, { ok: true }>
  | (Extract<ValidationResult, { ok: false }> & { readonly kind: DeadLetterReason });

/** What makes a message acceptable before the ledger is asked: JSON, the schema, and the key of its resource. */
export function checkMessage(
  { key, value }: Pick<IncomingMessage, 'key' | 'value'>,
  validator: EventValidator,
): CheckedMessage {
  let json: unknown;
  try {
    json = JSON.parse(value ?? '');
  } catch {
    return { ok: false, reason: 'invalid JSON', kind: 'invalid_json' };
  }
  const result = validator.validate(json);
  if (!result.ok) return { ...result, kind: 'schema_violation' };
  if (key !== result.event.resourceId) {
    return { ok: false, reason: 'message key must equal resourceId', kind: 'key_mismatch' };
  }
  return result;
}
