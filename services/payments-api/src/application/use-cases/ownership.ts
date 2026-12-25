import type { PayerId } from '../../domain/payer/value-objects.js';
import type { Actor } from '../dto/actor.js';

/** A user is one payer; an admin is none. */
export const isPayer = (actor: Actor, payerId: PayerId): boolean => actor.role === 'user' && actor.payerId === payerId;

/** What belongs to this payer: for the payer and the admins. For anybody else, answer as if it did not exist. */
export const canSee = (actor: Actor, payerId: PayerId): boolean => actor.role === 'admin' || isPayer(actor, payerId);
