import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { load } from 'js-yaml';
import { templateOf, textOf } from './cloudformation';

interface Service {
  readonly image: string;
  readonly ports?: readonly string[];
  readonly mem_limit: string;
  readonly environment?: Readonly<Record<string, unknown>>;
}
const { services } = load(textOf('compose.yml')) as { services: Readonly<Record<string, Service>> };
const local = load(readFileSync('docker-compose.yml', 'utf8')) as { services: Readonly<Record<string, Service>> };

test('the instance: only the gateway has a port', () => {
  const published = Object.entries(services).filter(([, { ports }]) => ports);
  expect(published.map(([name, { ports }]) => [name, ports])).toEqual([['gateway', ['8080:8080']]]);
});

test('the instance: every service has a limit, and together they fit in memory and swap', () => {
  const limits = Object.values(services).map(({ mem_limit }) => Number(/^(\d+)m$/.exec(mem_limit)?.[1]));
  const total = limits.reduce((sum, limit) => sum + limit, 0);
  expect(total).toBeLessThan(1700); // 2 GB, less what the system takes (docs/adr/0019-aws-demo.md)
});

test('payments-api: nothing of the tests, data kept, cookie by HTTPS only, and the payer only comes back to this site', () => {
  expect(services['payments-api']?.environment).toMatchObject({
    TEST_HOOKS: 0,
    TEST_SESSIONS: 0,
    PERSISTENCE: 'postgres',
    PGSSLMODE: 'verify-full',
    REFUNDS_ENABLED: 1,
    BEHIND_HTTPS: 1,
    RATE_LIMIT_CREATIONS_PER_MINUTE: 30,
    RATE_LIMIT_PASSWORDS_PER_MINUTE: 20,
    RATE_LIMIT_WEBHOOK_PER_MINUTE: 600,
    SESSION_COOKIE_SECURE: 1,
    RETURN_URL_ORIGINS: '${PUBLIC_URL:?}',
  });
});

test('a password is never written here: it is a variable that must exist', () => {
  for (const { environment = {} } of Object.values(services))
    for (const [name, value] of Object.entries(environment))
      if (/PASSWORD$|ACCOUNTS$|KEY$/.test(name)) expect(value, name).toMatch(/^\$\{[A-Z_]+:\?\}$/);
});

test('the images that are not ours have the version of docker-compose.yml', () => {
  for (const [name, origin] of [
    ['prism', 'mangopay-mock'],
    ['redpanda', 'redpanda'],
  ] as const)
    expect(services[name]?.image).toBe(local.services[origin]?.image);
});

test('each of our images is built by the release, and has its repository', () => {
  const built = [...textOf('release.sh').matchAll(/^push (\S+) (\S+)$/gm)].map(([, name, file]) => ({ name, file }));
  const used = Object.values(services).flatMap(({ image }) => /^\$\{REGISTRY:\?\}\/([a-z-]+):/.exec(image)?.[1] ?? []);
  const names = [...new Set([...used, 'ops'])].sort();
  expect(built.map(({ name }) => name).sort()).toEqual(names);
  const repositories = Object.values(templateOf('template.yml').Resources)
    .filter(({ Type }) => Type === 'AWS::ECR::Repository')
    .map(({ Properties }) => (Properties['RepositoryName'] as { Sub: string }).Sub.replace('${AWS::StackName}/', ''));
  expect(repositories.sort()).toEqual(names);
  for (const { file } of built) expect(readFileSync(file ?? '', 'utf8')).toMatch(/^USER node$/m);
});

test('the scripts stop at the first error', () => {
  const scripts = ['', 'host/'].flatMap(folder => readdirSync(`infra/aws/${folder}`).map(name => `${folder}${name}`));
  for (const name of scripts.filter(file => file.endsWith('.sh') && file !== 'lib.sh'))
    expect(textOf(name), name).toMatch(/^set -e(uo pipefail|u)$/m);
});

test('the workflow does nothing by itself, nor before AWS is ready', () => {
  const workflow = load(readFileSync('.github/workflows/aws.yml', 'utf8')) as {
    on: Record<string, unknown>;
    jobs: { demo: { if: string; environment: { name: string } } };
  };
  expect(Object.keys(workflow.on)).toEqual(['workflow_dispatch']);
  expect(workflow.jobs.demo.if).toBe("vars.AWS_ROLE_ARN != ''");
  expect(workflow.jobs.demo.environment.name).toBe('aws'); // the one the role of AWS names
});

test('the release: images, then the pages, then the API. A page older than the API has no words for a new alert (ADR 0018)', () => {
  const folder = mkdtempSync(join(tmpdir(), 'release-'));
  const calls = join(folder, 'calls');
  const answers = `case "$*" in
  *describe-images*) exit 1 ;;
  *PingStatus*) echo Online ;;
  *Status*) echo Success ;;
  *) echo something ;;
esac`;
  for (const [name, body] of Object.entries({ aws: answers, docker: '', npm: '', sleep: '' })) {
    writeFileSync(join(folder, name), `#!/bin/bash\necho "${name} $*" >>"${calls}"\n${body}\n`);
    chmodSync(join(folder, name), 0o755);
  }
  const env = { ...process.env, PATH: `${folder}:${process.env['PATH']}` };
  const { status, stderr } = spawnSync('infra/aws/release.sh', { env, encoding: 'utf8' });
  expect(status, stderr).toBe(0);
  const done = readFileSync(calls, 'utf8');
  const steps = [
    'docker push',
    'npm run build',
    'PingStatus',
    's3 sync',
    'create-invalidation',
    'send-command',
    '--delete',
  ];
  const order = steps.map(step => done.indexOf(step));
  expect(order).not.toContain(-1);
  expect(order).toEqual([...order].sort((a, b) => a - b));
});

test('no metrics: nothing reads them there, and they make the dashboard read every pay-in each minute', () => {
  for (const { environment = {} } of Object.values(services)) expect(environment['METRICS_PORT']).toBeUndefined();
});
