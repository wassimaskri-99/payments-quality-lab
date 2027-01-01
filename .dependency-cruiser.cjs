/**
 * Clean Architecture rules, checked in CI with `npm run lint:arch`. A broken rule fails the build.
 *
 *   domain  <-  application  <-  infrastructure / interface  <-  main
 *
 * Dependencies point inwards only. Frameworks (fastify, kafkajs, ajv, js-yaml) live at the edges.
 * A new rule needs a planted violation in tests/architecture/guards.spec.ts, which proves that it catches something.
 */
// every service, also the next one; checkout-client is a library for the browser, without layers
const SVC = '^services/(?!checkout-client/)[^/]+/src';
const layer = name => `${SVC}/${name}/`;
const WEB = '^apps/checkout-web/src/app';
const TEST_HOOKS = '/interface/http/routes/test-hooks\\.routes\\.ts$';
const LAYERS = [
  `${SVC}/(domain|application|infrastructure|interface|main)/`,
  `${WEB}/(domain|application|infrastructure|ui)/`,
  `${WEB}/app\\.(config|routes)\\.ts$`,
];
/** Specs and fakes: next to the code of the front-end, never part of it. */
const TEST_CODE = ['\\.spec\\.ts$', '/fake-[^/]+\\.ts$'];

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
      from: { path: layer('interface'), pathNot: TEST_HOOKS },
      to: { path: [layer('infrastructure'), layer('main')] },
    },
    {
      name: 'test-hooks-read-the-publisher-only',
      comment: 'the exception above is for this one adapter (docs/adr/0004-clean-architecture.md)',
      severity: 'error',
      from: { path: TEST_HOOKS },
      to: { path: [layer('infrastructure'), layer('main')], pathNot: '/infrastructure/messaging/publishers\\.ts$' },
    },
    {
      name: 'only-main-is-the-entry-point',
      comment: 'nothing imports main/ (it imports everything)',
      severity: 'error',
      from: { pathNot: layer('main') },
      to: { path: layer('main') },
    },
    {
      name: 'src-files-belong-to-a-layer',
      comment: 'no utils/ or shared/ beside the layers: no other rule would look at it',
      severity: 'error',
      from: { path: [`${SVC}/`, `${WEB}/`], pathNot: LAYERS },
      to: {},
    },
    {
      name: 'nothing-uses-a-file-outside-the-layers',
      comment: 'the same for a file that imports nothing itself',
      severity: 'error',
      from: {},
      to: { path: [`${SVC}/`, `${WEB}/`], pathNot: LAYERS },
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
      name: 'metrics-library-only-in-infrastructure',
      comment: 'use cases and controllers count through the port Metrics (docs/adr/0018-metrics-and-slo.md)',
      severity: 'error',
      from: { path: SVC, pathNot: layer('infrastructure') },
      to: { path: 'node_modules/prom-client' },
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
      name: 'services-ship-what-they-import',
      comment: 'the images are installed with --omit=dev: a development dependency is there by luck, or not at all',
      severity: 'error',
      from: { path: SVC },
      to: { dependencyTypes: ['npm-dev'] },
    },
    {
      name: 'checkout-client-stands-alone',
      comment: 'it runs in a browser: no library, no module of Node, no service',
      severity: 'error',
      from: { path: '^services/checkout-client/' },
      to: { pathNot: '^services/checkout-client/' },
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
      name: 'web-infrastructure-not-to-ui',
      comment: 'an adapter tells what happened through a port or a callback, never a page',
      severity: 'error',
      from: { path: `${WEB}/infrastructure/` },
      to: { path: `${WEB}/ui/` },
    },
    {
      name: 'web-pages-never-call-the-api',
      comment: 'pages talk to use cases; only app.config.ts wires the adapters',
      severity: 'error',
      from: { path: `${WEB}/ui/` },
      to: { path: [`${WEB}/infrastructure/`, '^services/', '@angular/common/http'] },
    },
    {
      name: 'web-composition-root-is-the-entry-point',
      severity: 'error',
      from: { path: `${WEB}/`, pathNot: `${WEB}/app\\.config\\.ts$` },
      to: { path: `${WEB}/app\\.(config|routes)\\.ts$` },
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
      from: { path: '^(services|apps)', pathNot: TEST_CODE },
      to: { path: ['^(tests|mocks)/', ...TEST_CODE] },
    },
  ],
  options: {
    doNotFollow: { path: 'node_modules' },
    tsPreCompilationDeps: true,
    tsConfig: { fileName: 'tsconfig.json' },
  },
};
