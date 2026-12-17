import { createServer, type Server } from 'node:http';
import type { Ledger } from '../../domain/ledger.js';

/** Read-only HTTP view for tests and humans: GET /health, /stats, /entries?resourceId=... */
export function startLedgerView(ledger: Ledger, port: number, host = '127.0.0.1'): Server {
  return createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (url.pathname === '/health') return send(200, { status: 'ok' });
    if (url.pathname === '/stats') return send(200, ledger.stats);
    if (url.pathname === '/entries') return send(200, ledger.list(url.searchParams.get('resourceId') ?? undefined));
    return send(404, { code: 'NOT_FOUND', message: 'unknown route' });
  }).listen(port, host);
}
