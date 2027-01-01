import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { expect, test } from '@playwright/test';
import { ESLint } from 'eslint';

// A guard that lets its violation pass protects nothing, and nobody sees it: here every rule of `npm run lint:arch` and every
// rule of ESLint about the layers gets a violation planted in a file of its own, and must catch it.

const API = 'services/payments-api/src';
const WORKER = 'services/ledger-worker/src';
const WEB = 'apps/checkout-web/src/app';
const CLIENT = 'services/checkout-client/src';

const DEPENDENCY_RULES = '.dependency-cruiser.cjs';

interface Planted {
  readonly rule: string;
  readonly from: string;
  /** A file of the project, or a package. */
  readonly to: string;
}

const PLANTED: readonly Planted[] = [
  { rule: 'no-circular', from: `${API}/domain/cycle-a.ts`, to: `${API}/domain/cycle-b.ts` },
  { rule: 'domain-depends-on-nothing', from: `${API}/domain/use-case.ts`, to: `${API}/application/a.ts` },
  { rule: 'domain-depends-on-nothing', from: `${WORKER}/domain/library.ts`, to: 'js-yaml' },
  {
    rule: 'application-depends-on-domain-only',
    from: `${API}/application/adapter.ts`,
    to: `${API}/infrastructure/a.ts`,
  },
  { rule: 'application-depends-on-domain-only', from: `${WORKER}/application/library.ts`, to: 'ajv' },
  {
    rule: 'infrastructure-not-to-interface-or-main',
    from: `${API}/infrastructure/route.ts`,
    to: `${API}/interface/a.ts`,
  },
  {
    rule: 'infrastructure-not-to-interface-or-main',
    from: `${API}/infrastructure/main.ts`,
    to: `${API}/main/config.ts`,
  },
  { rule: 'interface-not-to-infrastructure', from: `${API}/interface/adapter.ts`, to: `${API}/infrastructure/a.ts` },
  {
    rule: 'test-hooks-read-the-publisher-only',
    from: `${API}/interface/http/routes/test-hooks.routes.ts`,
    to: `${API}/infrastructure/a.ts`,
  },
  { rule: 'only-main-is-the-entry-point', from: `${API}/interface/main.ts`, to: `${API}/main/config.ts` },
  { rule: 'src-files-belong-to-a-layer', from: `${API}/utils.ts`, to: `${API}/domain/a.ts` },
  { rule: 'src-files-belong-to-a-layer', from: `${WEB}/shared/utils.ts`, to: `${WEB}/domain/a.ts` },
  { rule: 'nothing-uses-a-file-outside-the-layers', from: `${API}/infrastructure/utils.ts`, to: `${API}/shared/a.ts` },
  { rule: 'domain-depends-on-nothing', from: 'services/a-third-service/src/domain/library.ts', to: 'pg' },
  { rule: 'http-framework-at-the-edge', from: `${API}/infrastructure/fastify.ts`, to: 'fastify' },
  { rule: 'kafka-only-in-infrastructure', from: `${WORKER}/interface/kafka.ts`, to: 'kafkajs' },
  { rule: 'metrics-library-only-in-infrastructure', from: `${API}/interface/prom.ts`, to: 'prom-client' },
  { rule: 'pg-only-in-the-postgres-adapter', from: `${API}/infrastructure/messaging/pg.ts`, to: 'pg' },
  { rule: 'services-are-independent', from: `${WORKER}/infrastructure/other-service.ts`, to: `${API}/domain/a.ts` },
  { rule: 'services-ship-what-they-import', from: `${WORKER}/infrastructure/dev-dependency.ts`, to: 'typescript' },
  { rule: 'checkout-client-stands-alone', from: `${CLIENT}/library.ts`, to: 'js-yaml' },
  { rule: 'checkout-client-stands-alone', from: `${CLIENT}/node.ts`, to: 'node:fs' },
  { rule: 'web-domain-depends-on-nothing', from: `${WEB}/domain/use-case.ts`, to: `${WEB}/application/a.ts` },
  {
    rule: 'web-application-depends-on-domain-only',
    from: `${WEB}/application/adapter.ts`,
    to: `${WEB}/infrastructure/a.ts`,
  },
  { rule: 'web-application-depends-on-domain-only', from: `${WEB}/application/angular.ts`, to: '@angular/core' },
  { rule: 'web-infrastructure-not-to-ui', from: `${WEB}/infrastructure/page.ts`, to: `${WEB}/ui/a.ts` },
  { rule: 'web-pages-never-call-the-api', from: `${WEB}/ui/adapter.ts`, to: `${WEB}/infrastructure/a.ts` },
  { rule: 'web-pages-never-call-the-api', from: `${WEB}/ui/client.ts`, to: '@checkout-client/a' },
  { rule: 'web-pages-never-call-the-api', from: `${WEB}/ui/http.ts`, to: '@angular/common/http' },
  { rule: 'web-composition-root-is-the-entry-point', from: `${WEB}/ui/root.ts`, to: `${WEB}/app.config.ts` },
  { rule: 'web-uses-checkout-client-only', from: `${WEB}/infrastructure/api.ts`, to: `${API}/domain/a.ts` },
  { rule: 'production-code-never-imports-tests', from: `${API}/infrastructure/test.ts`, to: 'tests/support/a.ts' },
  { rule: 'production-code-never-imports-tests', from: `${WEB}/ui/fake.ts`, to: `${WEB}/application/fake-gateway.ts` },
];

const isFile = (to: string) => to.endsWith('.ts');

/** A project of its own, with only the planted files, checked with the real rules. */
function cruisePlanted(directory: string): ReadonlySet<string> {
  const write = (path: string, content: string) => {
    mkdirSync(dirname(join(directory, path)), { recursive: true });
    writeFileSync(join(directory, path), content);
  };
  write(`${CLIENT}/a.ts`, 'export const a = 1;\n');
  for (const { to } of PLANTED.filter(({ to }) => isFile(to))) write(to, 'export const a = 1;\n');
  for (const { from, to } of PLANTED) {
    write(from, `import * as a from '${isFile(to) ? resolve(directory, to) : to}';\nexport { a };\n`);
  }
  write(`${API}/domain/cycle-b.ts`, `import * as a from './cycle-a';\nexport { a };\n`);
  for (const file of ['tsconfig.json', 'package.json', DEPENDENCY_RULES]) copyFileSync(file, join(directory, file));
  const cruiser = resolve('node_modules/dependency-cruiser/bin/dependency-cruiser.mjs');
  const args = [cruiser, 'services', 'apps', '--config', DEPENDENCY_RULES, '--output-type', 'json'];
  const output = execFileSync(process.execPath, args, { cwd: directory, encoding: 'utf8' });
  const { summary } = JSON.parse(output) as {
    summary: { violations: { from: string; rule: { name: string } }[] };
  };
  return new Set(summary.violations.map(({ from, rule }) => `${rule.name}: ${from}`));
}

test.describe('Rules of dependency-cruiser', () => {
  let caught: ReadonlySet<string>;
  test.beforeAll(() => {
    caught = cruisePlanted(test.info().outputPath('planted'));
  });

  for (const { rule, from, to } of PLANTED) {
    test(`${rule}: ${from} -> ${to}`, () => {
      expect([...caught]).toContain(`${rule}: ${from}`);
    });
  }

  test('no rule without a planted violation', () => {
    const { forbidden } = createRequire(__filename)(resolve(DEPENDENCY_RULES)) as { forbidden: { name: string }[] };
    expect(new Set(PLANTED.map(({ rule }) => rule))).toEqual(new Set(forbidden.map(({ name }) => name)));
  });
});

/** What the code of a layer must ask from a port, or leave to another layer. */
const HIDDEN: readonly { readonly file: string; readonly code: string; readonly rule: string }[] = [
  { file: `${API}/domain/a.ts`, code: 'new Date()', rule: 'no-restricted-syntax' },
  { file: `${API}/application/a.ts`, code: 'Date.now()', rule: 'no-restricted-properties' },
  { file: `${WORKER}/application/a.ts`, code: 'Math.random()', rule: 'no-restricted-properties' },
  { file: `${API}/application/a.ts`, code: 'crypto.randomUUID()', rule: 'no-restricted-globals' },
  { file: `${API}/application/a.ts`, code: 'setTimeout(() => 1, 1)', rule: 'no-restricted-globals' },
  { file: `${WORKER}/domain/a.ts`, code: 'fetch("http://ledger")', rule: 'no-restricted-globals' },
  { file: `${WEB}/application/a.ts`, code: 'new Date()', rule: 'no-restricted-syntax' },
  { file: `${WEB}/domain/a.ts`, code: 'location.href', rule: 'no-restricted-globals' },
  { file: `${API}/infrastructure/a.ts`, code: 'process.env', rule: 'no-restricted-properties' },
  { file: `${WORKER}/interface/a.ts`, code: 'process.env', rule: 'no-restricted-properties' },
  { file: `${API}/interface/a.ts`, code: 'fetch("http://mangopay")', rule: 'no-restricted-globals' },
  { file: `${WEB}/ui/a.ts`, code: 'fetch("/api/payins")', rule: 'no-restricted-globals' },
  { file: `${WEB}/ui/a.ts`, code: 'sessionStorage.clear()', rule: 'no-restricted-globals' },
];

test.describe('Rules of ESLint about the layers', () => {
  const eslint = new ESLint();
  const rulesBrokenBy = async (file: string, code: string) => {
    const [result] = await eslint.lintText(code, { filePath: file });
    return result?.messages.map(({ ruleId }) => ruleId);
  };

  for (const { file, code, rule } of HIDDEN) {
    test(`${rule}: ${code} in ${file}`, async () => {
      expect(await rulesBrokenBy(file, `export const a = ${code};\n`)).toContain(rule);
    });
  }

  test('no-restricted-imports: random ids from node:crypto in the application layer', async () => {
    const code = "import { randomUUID } from 'node:crypto';\nexport const a = randomUUID();\n";
    expect(await rulesBrokenBy(`${API}/application/a.ts`, code)).toContain('no-restricted-imports');
  });

  test('the adapters and the composition root may use them', async () => {
    expect(await rulesBrokenBy(`${API}/infrastructure/a.ts`, 'export const a = [new Date(), fetch("/")];\n')).toEqual(
      [],
    );
    expect(await rulesBrokenBy(`${API}/main/a.ts`, 'export const a = process.env;\n')).toEqual([]);
  });
});
