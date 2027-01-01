import { createServer } from 'node:http';
import { once } from 'node:events';

/** What Prometheus reads, and its format. */
export interface Exposition {
  readonly contentType: string;
  render(): Promise<string>;
}

export interface MetricsAddress {
  readonly port: number;
  readonly host: string;
}

/**
 * GET /metrics on a port of its own, never the public one (docs/adr/0018-metrics-and-slo.md). Rejects when the port is taken.
 * Returns the function that stops it.
 */
export async function listenForMetrics(metrics: Exposition, { port, host }: MetricsAddress): Promise<() => void> {
  const server = createServer((req, res) => {
    if (req.method !== 'GET' || req.url !== '/metrics') return void res.writeHead(404).end();
    metrics.render().then(
      text => res.writeHead(200, { 'content-type': metrics.contentType }).end(text),
      () => res.writeHead(500).end(),
    );
  });
  server.listen(port, host);
  await once(server, 'listening');
  return () => {
    server.close();
    server.closeAllConnections();
  };
}
