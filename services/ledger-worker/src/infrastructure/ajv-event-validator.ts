import Ajv, { type ValidateFunction } from 'ajv';
import addFormats from 'ajv-formats';
import type { EventValidator, ValidationResult } from '../application/ports/ports.js';
import type { PaymentEventFact } from '../domain/ledger.js';

type DateField = 'occurredAt' | 'receivedAt';

/** The message as the JSON Schema describes it: dates are still strings. */
type PaymentEventMessage = Omit<PaymentEventFact, DateField> & Readonly<Record<DateField, string>>;

export class AjvEventValidator implements EventValidator {
  private readonly ajv = new Ajv({ allErrors: true });
  private readonly check: ValidateFunction<PaymentEventMessage>;

  constructor(schema: object) {
    addFormats(this.ajv);
    this.check = this.ajv.compile<PaymentEventMessage>(schema);
  }

  validate(json: unknown): ValidationResult {
    if (!this.check(json)) return { ok: false, reason: this.ajv.errorsText(this.check.errors) };
    const { eventId, type, resourceId, payin, refund } = json;
    const [occurredAt, receivedAt] = [new Date(json.occurredAt), new Date(json.receivedAt)];
    // the format accepts a leap second (23:59:60), Date does not
    if (Number.isNaN(occurredAt.getTime())) return { ok: false, reason: 'occurredAt is not a usable date' };
    if (refund && !payin) return { ok: false, reason: 'refund without its payin' };
    const known = { ...(payin ? { payin } : {}), ...(refund ? { refund } : {}) };
    return { ok: true, event: { eventId, type, resourceId, occurredAt, receivedAt, ...known } };
  }
}
