import type { FastifyInstance } from 'fastify';
import type { CreateRefund } from '../../../application/use-cases/create-refund.js';
import type { GetPayinDetails } from '../../../application/use-cases/get-payin-details.js';
import type { ListAllPayins, ListAllPayinsQuery } from '../../../application/use-cases/list-all-payins.js';
import type { ListPayers } from '../../../application/use-cases/list-payers.js';
import type { ReadDashboard } from '../../../application/use-cases/read-dashboard.js';
import type { Currency } from '../../../domain/payin/value-objects.js';
import type { PayinStatus } from '../../../domain/payin/payin.js';
import type { RefundStatus } from '../../../domain/refund/refund.js';
import { sessionOf } from '../access.js';
import { contextOf } from '../correlation.js';
import { idempotencyKeyOf } from '../idempotency-key.js';
import { dateOf, numberOf, type PageParams, pageQueryOf } from '../list-query.js';
import { bodySchema, listQuerySchema } from '../openapi-contract.js';

/** Query string of GET /admin/payins, checked by the contract, still in text. */
interface AdminPayinsParams extends PageParams {
  readonly id?: string;
  readonly payerId?: string;
  readonly status?: PayinStatus;
  readonly refundStatus?: RefundStatus;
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
  readonly createRefund: CreateRefund;
  readonly readDashboard: ReadDashboard;
}

/** HTTP body of POST /admin/payins/{id}/refunds (schema CreateRefundRequest of the contract). */
interface CreateRefundRequest {
  readonly amount: { readonly value: number; readonly currency: string };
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

  refundRoute(app, useCases.createRefund);
  dashboardRoute(app, useCases.readDashboard);
}

function dashboardRoute(app: FastifyInstance, readDashboard: ReadDashboard): void {
  app.get<{ Querystring: { readonly from?: string; readonly to?: string } }>(
    '/admin/dashboard',
    { config, schema: { querystring: listQuerySchema('/admin/dashboard') } },
    async req => {
      const { from, to } = req.query;
      return readDashboard.execute({ from: dateOf('from', from), to: dateOf('to', to) }, contextOf(req));
    },
  );
}

/** 201 = the refund is recorded, whatever Mangopay answered: its status tells. */
function refundRoute(app: FastifyInstance, createRefund: CreateRefund): void {
  app.post<{ Params: { id: string }; Body: CreateRefundRequest }>(
    '/admin/payins/:id/refunds',
    { config: { ...config, limit: 'creations' }, schema: { body: bodySchema('CreateRefundRequest') } },
    async (req, reply) => {
      const { accountId, email } = sessionOf(req).session;
      const { refund, replayed } = await createRefund.execute(
        {
          payinId: req.params.id,
          amount: req.body.amount,
          idempotencyKey: idempotencyKeyOf(req),
          requestedBy: { accountId, email },
        },
        contextOf(req),
      );
      return reply.code(201).header('Idempotent-Replayed', String(replayed)).send(refund);
    },
  );
}
