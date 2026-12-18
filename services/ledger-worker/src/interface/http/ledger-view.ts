import { createServer, type Server } from 'node:http';
import type { LedgerRepository } from '../../application/ports/ledger-repository.js';
import type { ProcessingStats } from '../../application/use-cases/process-payment-event.js';

export interface LedgerViewDeps {
  readonly ledger: Pick<LedgerRepository, 'list'>;
  readonly stats: () => ProcessingStats;
}

interface Answer {
  readonly status: number;
  readonly body: unknown;
}

async function answer(url: URL, { ledger, stats }: LedgerViewDeps): Promise<Answer> {
  switch (url.pathname) {
    case '/health':
      return { status: 200, body: { status: 'ok' } };
    case '/stats':
      return { status: 200, body: stats() };
    case '/entries':
      return { status: 200, body: await ledger.list(url.searchParams.get('resourceId') ?? undefined) };
    default:
      return { status: 404, body: { code: 'NOT_FOUND', message: 'unknown route' } };
  }
}

const UNAVAILABLE: Answer = {
  status: 503,
  body: { code: 'STORAGE_UNAVAILABLE', message: 'Storage unavailable, retry later' },
};

/** Read-only HTTP view for tests and humans: GET /health, /stats, /entries?resourceId=... */
export function startLedgerView(deps: LedgerViewDeps, port: number, host: string): Server {
  return createServer((req, res) => {
    void answer(new URL(req.url ?? '/', 'http://localhost'), deps)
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
