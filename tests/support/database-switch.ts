import { createServer } from 'node:http';
import { TcpProxy } from './tcp-proxy';

// Started by scripts/karate.sh outage, between the services and PostgreSQL. PUT {"down":true} cuts every connection and refuses
// the new ones, as a database that has just stopped; {"down":false} lets them pass again. PostgreSQL itself is not touched.
const port = (name: string) => Number(process.env[name]);

async function main(): Promise<void> {
  const proxy = new TcpProxy(port('DB_TARGET_PORT'));
  await proxy.start(port('DB_SWITCH_PORT'));
  createServer((req, res) => {
    let body = '';
    req.on('data', chunk => (body += String(chunk)));
    req.on('end', () => {
      if (req.method === 'PUT') {
        if ((JSON.parse(body) as { down: boolean }).down) proxy.down();
        else proxy.mode = 'up';
      }
      res.writeHead(204).end();
    });
  }).listen(port('DB_SWITCH_CONTROL_PORT'), '127.0.0.1');
}

void main();
