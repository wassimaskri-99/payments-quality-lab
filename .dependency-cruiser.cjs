/** Architecture rules, checked in CI with `npm run lint:arch`. A broken rule fails the build. */
const API = '^services/payments-api/src';
module.exports = {
  forbidden: [
    { name: 'no-circular', severity: 'error', from: {}, to: { circular: true } },
    {
      name: 'domain-is-pure',
      comment: 'domain/ holds types and pure functions: no framework, no I/O, no other layer',
      severity: 'error',
      from: { path: `${API}/domain` },
      to: { pathNot: [`${API}/domain`, '^node:crypto$', '^crypto$'] },
    },
    {
      name: 'core-knows-no-http',
      comment: 'use cases and adapters never import the HTTP layer or Fastify',
      severity: 'error',
      from: { path: `${API}/(domain|users|events|idempotency|providers|errors|config)` },
      to: { path: [`${API}/http`, 'node_modules/fastify'] },
    },
    {
      name: 'http-only-from-composition-root',
      comment: 'only app.ts wires the routes',
      severity: 'error',
      from: { path: API, pathNot: [`${API}/app\\.ts$`, `${API}/http`] },
      to: { path: `${API}/http` },
    },
    {
      name: 'providers-are-leaves',
      comment: 'the Mangopay adapter depends only on config and domain types',
      severity: 'error',
      from: { path: `${API}/providers` },
      to: { path: `${API}/(users|events|idempotency|http)` },
    },
    {
      name: 'services-are-independent',
      comment: 'payments-api, ledger-worker and checkout-client talk over HTTP/Kafka, never by import',
      severity: 'error',
      from: { path: '^services/([^/]+)/' },
      to: { path: '^services/', pathNot: '^services/$1/' },
    },
    {
      name: 'production-code-never-imports-tests',
      severity: 'error',
      from: { path: '^services' },
      to: { path: '^tests' },
    },
  ],
  options: {
    doNotFollow: { path: 'node_modules' },
    tsPreCompilationDeps: true,
    tsConfig: { fileName: 'tsconfig.json' },
  },
};
