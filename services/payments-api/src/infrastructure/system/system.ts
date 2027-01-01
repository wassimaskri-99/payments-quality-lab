import { randomBytes } from 'node:crypto';
import type { Clock, IdGenerator } from '../../application/ports/system.js';
import { AccountId } from '../../domain/account/value-objects.js';
import { PayerId } from '../../domain/payer/value-objects.js';
import { PayinId } from '../../domain/payin/value-objects.js';
import { RefundId } from '../../domain/refund/refund.js';

export const systemClock: Clock = { now: () => new Date() };

export const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

/** The secret of a session: 256 bits, URL-safe. */
export const randomToken = (): string => randomBytes(32).toString('base64url');

export const randomIds: IdGenerator = {
  newPayerId: () => PayerId.parse(`usr_${randomBytes(6).toString('hex')}`),
  newPayinId: () => PayinId.parse(`pay_${randomBytes(6).toString('hex')}`),
  newAccountId: () => AccountId.parse(`acc_${randomBytes(6).toString('hex')}`),
  newRefundId: () => RefundId.parse(`ref_${randomBytes(6).toString('hex')}`),
};
