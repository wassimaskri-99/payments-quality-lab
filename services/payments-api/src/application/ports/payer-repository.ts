import type { Payer } from '../../domain/payer/payer.js';
import type { PayerId } from '../../domain/payer/value-objects.js';
import type { PageRequest } from './page-request.js';

export interface PayerRepository {
  /**
   * Stores a payer once per provider user and returns the stored payer. When the provider user is already
   * stored for the same person (a retry after a crash between "saved" and "answered"), the existing payer is
   * returned: nobody gets two ids. Rejects when that provider user belongs to someone else.
   */
  save(payer: Payer): Promise<Payer>;
  findById(id: PayerId): Promise<Payer | undefined>;
  /** In any order, without the unknown ones. */
  findByIds(ids: readonly PayerId[]): Promise<readonly Payer[]>;
  /** The newest first. `id` = exactly this payer. */
  findPage(filter: { readonly id?: string | undefined }, page: PageRequest): Promise<readonly Payer[]>;
}
