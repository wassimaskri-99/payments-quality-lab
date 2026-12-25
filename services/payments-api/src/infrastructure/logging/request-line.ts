const TECHNICAL_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** An id chosen by a caller, for the logs: undefined unless it looks like one. An email never does. */
export const loggableId = (value: unknown): string | undefined =>
  typeof value === 'string' && TECHNICAL_ID.test(value) ? value : undefined;

/** The part of a Fastify request that is read here. The router gives neither route, params nor query when it gives up. */
interface LoggedRequest {
  readonly method: string;
  readonly routeOptions?: { readonly url?: string | undefined };
  readonly params?: unknown;
  readonly query?: unknown;
}

/**
 * pino serializer of `req`: never the address, its query string or the IP address of the caller, which are or can hold
 * personal data (docs/data/personal-data.md). `resource` finds a refused webhook.
 */
export function requestLine({ method, routeOptions, params, query }: LoggedRequest) {
  const { id } = (params ?? {}) as { id?: unknown };
  const { RessourceId } = (query ?? {}) as { RessourceId?: unknown };
  const resource = loggableId(id ?? RessourceId);
  return { method, route: routeOptions?.url ?? 'unmatched', ...(resource === undefined ? {} : { resource }) };
}
