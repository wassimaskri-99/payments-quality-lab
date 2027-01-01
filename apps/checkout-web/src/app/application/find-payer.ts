import type { Payer } from '../domain/payer';
import type { PaymentsGateway } from './payments-gateway';
import { type Result, resultOf } from './result';

/** Use case: read a payer, one's own for a user, anybody for an admin. */
export class FindPayer {
  constructor(private readonly gateway: PaymentsGateway) {}

  execute(payerId: string): Promise<Result<Payer>> {
    return resultOf(this.gateway.find(payerId));
  }
}
