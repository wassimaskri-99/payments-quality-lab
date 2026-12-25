import type { Payer } from '../domain/payer';
import type { PayerDraft } from '../domain/payer-draft';
import { PaymentsFailure, type PaymentsGateway } from './payments-gateway';

/** Fake for the tests: idempotent like payments-api, and failing on demand. */
export class FakeGateway implements PaymentsGateway {
  readonly keys: string[] = [];
  private readonly payers = new Map<string, Payer>();
  private readonly failures: PaymentsFailure[] = [];

  failNext(...failures: PaymentsFailure[]): void {
    this.failures.push(...failures);
  }

  register(draft: PayerDraft, idempotencyKey: string): Promise<Payer> {
    this.keys.push(idempotencyKey);
    return this.answer(() => {
      const payer = this.payers.get(idempotencyKey) ?? { id: `usr_00000000000${this.payers.size + 1}`, ...draft };
      this.payers.set(idempotencyKey, payer);
      return payer;
    });
  }

  find(payerId: string): Promise<Payer> {
    return this.answer(() => {
      const payer = [...this.payers.values()].find(({ id }) => id === payerId);
      if (!payer) throw new PaymentsFailure('notFound');
      return payer;
    });
  }

  private async answer(result: () => Payer): Promise<Payer> {
    const failure = this.failures.shift();
    if (failure) throw failure;
    return result();
  }
}
