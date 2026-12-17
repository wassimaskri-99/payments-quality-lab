import type { Payer } from '../../domain/payer/payer.js';
import type { PayerView } from './payer.dto.js';

export const toPayerView = (p: Payer): PayerView => ({
  id: p.id,
  firstName: p.firstName,
  lastName: p.lastName,
  email: p.email,
  providerUserId: p.providerUserId,
  createdAt: p.createdAt.toISOString(),
});
