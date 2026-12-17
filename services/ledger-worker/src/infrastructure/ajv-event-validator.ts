import Ajv, { type ValidateFunction } from 'ajv';
import addFormats from 'ajv-formats';
import type { EventValidator, ValidationResult } from '../application/ports/ports.js';
import type { PaymentEventFact } from '../domain/ledger.js';

export class AjvEventValidator implements EventValidator {
  private readonly ajv = new Ajv({ allErrors: true });
  private readonly check: ValidateFunction<PaymentEventFact>;

  constructor(schema: object) {
    addFormats(this.ajv);
    this.check = this.ajv.compile<PaymentEventFact>(schema);
  }

  validate(json: unknown): ValidationResult {
    if (!this.check(json)) return { ok: false, reason: this.ajv.errorsText(this.check.errors) };
    const { eventId, type, resourceId, occurredAt } = json;
    return { ok: true, event: { eventId, type, resourceId, occurredAt } };
  }
}
