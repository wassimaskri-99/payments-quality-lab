/**
 * Clean Architecture rules, checked in CI with `npm run lint:arch`. A broken rule fails the build.
 *
 *   domain  <-  application  <-  infrastructure / interface  <-  main
 *
 * Dependencies point inwards only. Frameworks (fastify, kafkajs, ajv, js-yaml) live at the edges.
 */
const SVC = '^services/(payments-api|ledger-worker)/src';
const layer = name => `${SVC}/${name}/`;
const WEB = '^apps/checkout-web/src/app';

module.exports = {
  forbidden: [
    { name: 'no-circular', severity: 'error', from: {}, to: { circular: true } },
    {
      name: 'domain-depends-on-nothing',
      comment: 'entities and value objects: no other layer, no library (only node:crypto)',
      severity: 'error',
      from: { path: layer('domain') },
      to: { pathNot: [layer('domain'), '^node:crypto$', '^crypto$'] },
    },
    {
      name: 'application-depends-on-domain-only',
      comment: 'use cases, ports and DTOs: domain + application, no framework, no adapter',
      severity: 'error',
      from: { path: layer('application') },
      to: { pathNot: [layer('domain'), layer('application'), '^node:crypto$', '^crypto$'] },
    },
    {
      name: 'infrastructure-not-to-interface-or-main',
      comment: 'adapters implement ports; they never call controllers or the composition root',
      severity: 'error',
      from: { path: layer('infrastructure') },
      to: { path: [layer('interface'), layer('main')] },
    },
    {
      name: 'interface-not-to-infrastructure',
      comment: 'controllers talk to use cases, not adapters (exception: test hooks read the recording publisher)',
      severity: 'error',
      from: { path: layer('interface'), pathNot: 'test-hooks\\.routes\\.ts$' },
      to: { path: [layer('infrastructure'), layer('main')] },
    },
    {
      name: 'only-main-is-the-entry-point',
      comment: 'nothing imports main/ (it imports everything)',
      severity: 'error',
      from: { pathNot: layer('main') },
      to: { path: layer('main'), pathNot: 'main/config\\.ts$' },
    },
    {
      name: 'http-framework-at-the-edge',
      severity: 'error',
      from: { path: SVC, pathNot: [layer('interface'), layer('main')] },
      to: { path: 'node_modules/fastify' },
    },
    {
      name: 'kafka-only-in-infrastructure',
      severity: 'error',
      from: { path: SVC, pathNot: layer('infrastructure') },
      to: { path: 'node_modules/kafkajs' },
    },
    {
      name: 'pg-only-in-the-postgres-adapter',
      comment: 'SQL and pg types stay in infrastructure/persistence/postgres',
      severity: 'error',
      from: { path: SVC, pathNot: '/infrastructure/persistence/postgres/' },
      to: { path: 'node_modules/(@types/)?pg/' },
    },
    {
      name: 'services-are-independent',
      comment: 'services talk over HTTP/Kafka, never by import',
      severity: 'error',
      from: { path: '^services/([^/]+)/' },
      to: { path: '^services/', pathNot: '^services/$1/' },
    },
    {
      name: 'web-domain-depends-on-nothing',
      severity: 'error',
      from: { path: `${WEB}/domain/`, pathNot: '\\.spec\\.ts$' },
      to: { pathNot: `${WEB}/domain/` },
    },
    {
      name: 'web-application-depends-on-domain-only',
      comment: 'no Angular, no HTTP: the use cases are plain classes',
      severity: 'error',
      from: { path: `${WEB}/application/`, pathNot: '\\.spec\\.ts$' },
      to: { pathNot: `${WEB}/(domain|application)/` },
    },
    {
      name: 'web-pages-never-call-the-api',
      comment: 'pages talk to use cases; only app.config.ts wires the adapters',
      severity: 'error',
      from: { path: `${WEB}/ui/` },
      to: { path: [`${WEB}/infrastructure/`, '^services/'] },
    },
    {
      name: 'web-uses-checkout-client-only',
      comment: 'the one library of services/ made for a front-end (Pact consumer)',
      severity: 'error',
      from: { path: '^apps/' },
      to: { path: '^services/', pathNot: '^services/checkout-client/src/' },
    },
    {
      name: 'production-code-never-imports-tests',
      severity: 'error',
      from: { path: '^(services|apps)' },
      to: { path: '^tests' },
    },
  ],
  options: {
    doNotFollow: { path: 'node_modules' },
    tsPreCompilationDeps: true,
    tsConfig: { fileName: 'tsconfig.json' },
  },
};
