import type { FastifyInstance } from 'fastify';
import type { GetPayinDetails } from '../../../application/use-cases/get-payin-details.js';
import type { ListAllPayins, ListAllPayinsQuery } from '../../../application/use-cases/list-all-payins.js';
import type { ListPayers } from '../../../application/use-cases/list-payers.js';
import type { Currency } from '../../../domain/payin/value-objects.js';
import type { PayinStatus } from '../../../domain/payin/payin.js';
import { dateOf, numberOf, type PageParams, pageQueryOf } from '../list-query.js';
import { listQuerySchema } from '../openapi-contract.js';

/** Query string of GET /admin/payins, checked by the contract, still in text. */
interface AdminPayinsParams extends PageParams {
  readonly id?: string;
  readonly payerId?: string;
  readonly status?: PayinStatus;
  readonly refundStatus?: string;
  readonly currency?: Currency;
  readonly minAmount?: string;
  readonly maxAmount?: string;
  readonly createdFrom?: string;
  readonly createdTo?: string;
}

const toQuery = ({
  id,
  payerId,
  status,
  refundStatus,
  currency,
  ...params
}: AdminPayinsParams): ListAllPayinsQuery => ({
  ...{ id, payerId, status, refundStatus, currency },
  ...pageQueryOf(params),
  minAmount: numberOf(params.minAmount),
  maxAmount: numberOf(params.maxAmount),
  createdFrom: dateOf('createdFrom', params.createdFrom),
  createdTo: dateOf('createdTo', params.createdTo),
});

export interface AdminUseCases {
  readonly listAllPayins: ListAllPayins;
  readonly getPayinDetails: GetPayinDetails;
  readonly listPayers: ListPayers;
}

const config = { access: 'admin' } as const;

export function adminRoutes(app: FastifyInstance, useCases: AdminUseCases): void {
  app.get<{ Querystring: AdminPayinsParams }>(
    '/admin/payins',
    { config, schema: { querystring: listQuerySchema('/admin/payins') } },
    async req => useCases.listAllPayins.execute(toQuery(req.query)),
  );

  app.get<{ Params: { id: string } }>('/admin/payins/:id', { config }, async req =>
    useCases.getPayinDetails.execute(req.params.id),
  );

  app.get<{ Querystring: PageParams & { readonly id?: string } }>(
    '/admin/payers',
    { config, schema: { querystring: listQuerySchema('/admin/payers') } },
    async req => useCases.listPayers.execute({ id: req.query.id, ...pageQueryOf(req.query) }),
  );
}
