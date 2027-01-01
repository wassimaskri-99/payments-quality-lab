// The only port that CloudFront reaches: an EC2 instance can be the origin of one VPC origin only, so on one port
// (docs/adr/0019-aws-demo.md). The payment page of the simulator goes to it, the rest to payments-api.
// Nothing is added to X-Forwarded-For: its last address stays the one CloudFront saw.
import { createServer, request } from 'node:http';

const API = new URL(process.env.API_URL ?? 'http://payments-api:3000');
const MANGOPAY = new URL(process.env.MANGOPAY_MOCK_URL ?? 'http://mangopay-mock:4030');
/** Strict: the rest of the simulator (its API, without a password) must stay out of reach. */
const PAYMENT_PAGE = /^\/secure-mode\/\w+(\/[a-z]+)?$/;

function refuse(res, host, error) {
  console.error(`gateway: no answer from ${host} (${error.code})`);
  if (res.headersSent) return res.destroy();
  res.writeHead(503, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify({ code: 'SERVICE_UNAVAILABLE', message: 'The service is starting or stopped' }));
}

const server = createServer((req, res) => {
  const { hostname, port } = PAYMENT_PAGE.test(req.url) ? MANGOPAY : API;
  const forwarded = request({ hostname, port, method: req.method, path: req.url, headers: req.headers });
  forwarded.on('error', error => refuse(res, hostname, error)); // also once the request is sent
  forwarded.on('response', answer => {
    res.writeHead(answer.statusCode, answer.headers);
    answer.on('error', () => res.destroy()).pipe(res);
  });
  res.on('close', () => forwarded.destroy()); // the caller is gone, or has its answer
  req.pipe(forwarded);
});
server.listen(Number(process.env.PORT ?? 8080));
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => server.close(() => process.exit(0)));
