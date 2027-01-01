import { createServer, type Server } from 'node:http';
import type { LedgerRepository } from '../../application/ports/ledger-repository.js';
import type { ProcessingStats } from '../../application/use-cases/process-payment-event.js';

export interface LedgerViewDeps {
  readonly ledger: Pick<LedgerRepository, 'list' | 'totals' | 'balances'>;
  readonly stats: () => ProcessingStats;
}

interface Answer {
  readonly status: number;
  readonly body: unknown;
}

const BASE = 'http://localhost';

const badRequest = (message: string): Answer => ({ status: 400, body: { code: 'VALIDATION_ERROR', message } });

async function answer(target: string, { ledger, stats }: LedgerViewDeps): Promise<Answer> {
  if (!URL.canParse(target, BASE)) return badRequest('unreadable URL');
  const url = new URL(target, BASE);
  const resourceId = url.searchParams.get('resourceId') ?? undefined;
  switch (url.pathname) {
    case '/health':
      return { status: 200, body: { status: 'ok' } };
    case '/stats':
      return { status: 200, body: stats() };
    case '/entries':
      // PostgreSQL cannot store U+0000, so no entry can have it
      if (resourceId?.includes('\0')) return badRequest('resourceId has a character that is not allowed');
      return { status: 200, body: await ledger.list(resourceId) };
    case '/totals':
      return { status: 200, body: await ledger.totals() };
    case '/balances':
      return { status: 200, body: await ledger.balances() };
    default:
      return { status: 404, body: { code: 'NOT_FOUND', message: 'unknown route' } };
  }
}

const UNAVAILABLE: Answer = {
  status: 503,
  body: { code: 'STORAGE_UNAVAILABLE', message: 'Storage unavailable, retry later' },
};

/** Read-only HTTP view for tests and humans: GET /health, /stats, /entries?resourceId=..., /totals, /balances */
export function startLedgerView(deps: LedgerViewDeps, port: number, host: string): Server {
  return createServer((req, res) => {
    void answer(req.url ?? '/', deps)
      .catch((error: unknown) => {
        console.error('ledger view:', error instanceof Error ? error.message : 'unknown error');
        return UNAVAILABLE;
      })
      .then(({ status, body }) => {
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(body));
      });
  }).listen(port, host);
}
