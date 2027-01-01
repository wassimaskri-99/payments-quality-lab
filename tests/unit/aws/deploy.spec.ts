import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, test } from '@playwright/test';

const ACCOUNT = 'admin@example.com=scrypt:hash';

/**
 * infra/aws/host/deploy.sh with false `aws` and `docker`: parameters are files of `store`, each call is a line of `calls`.
 * FAIL_PUT: Parameter Store refuses to write. MIGRATION_STATUS: what the migrations end with.
 */
function instance() {
  const folder = mkdtempSync(join(tmpdir(), 'deploy-'));
  const [bin, store, calls] = [join(folder, 'bin'), join(folder, 'store'), join(folder, 'calls')];
  for (const directory of [bin, store]) mkdirSync(directory);
  const command = (name: string, body: string) => {
    writeFileSync(join(bin, name), `#!/bin/bash\necho "${name} $*" >>"${calls}"\n${body}\n`);
    chmodSync(join(bin, name), 0o755);
  };
  command(
    'aws',
    `name=$(grep -oE -- '--name [^ ]+' <<<"$*" | sed 's#.*/##')
case "$2" in
  get-parameter) cat "${store}/$name" ;;
  put-parameter) [ -z "\${FAIL_PUT:-}" ] && [ ! -e "${store}/$name" ] && cat >"${store}/$name" ;;
esac`,
  );
  command(
    'docker',
    `case "$*" in
  *hash-password*) cat >/dev/null; echo scrypt:hash ;;
  *migrate.sh) exit "\${MIGRATION_STATUS:-0}" ;;
esac`,
  );
  for (const name of ['curl', 'timeout', 'sleep']) command(name, 'exit 0');
  writeFileSync(join(store, 'db-host'), 'db.example.com');
  writeFileSync(join(store, 'public-url'), 'https://demo.example.com');
  writeFileSync(join(store, 'db-master-password'), 'the-master-password');

  const secrets = () =>
    Object.fromEntries(
      readdirSync(store)
        .filter(name => name.endsWith('password') || name === 'admin-accounts')
        .map(name => [name, readFileSync(join(store, name), 'utf8')]),
    );
  const deploy = (env: Record<string, string> = {}) => {
    const { status, stdout, stderr } = spawnSync(resolve('infra/aws/host/deploy.sh'), {
      env: { PATH: `${bin}:${process.env['PATH']}`, STACK: 'demo', REGISTRY: 'registry/demo', VERSION: 'v', ...env },
      encoding: 'utf8',
    });
    return { status, output: stdout + stderr, calls: existsSync(calls) ? readFileSync(calls, 'utf8') : '' };
  };
  return { deploy, secrets };
}

test('first deployment: makes the secrets, and shows them nowhere', () => {
  const { deploy, secrets } = instance();
  const { status, output, calls } = deploy();
  expect(status, output).toBe(0);
  const made = secrets();
  expect(Object.keys(made).sort()).toEqual([
    'admin-accounts',
    'admin-password',
    'db-master-password',
    'ledger-app-password',
    'ledger-migrator-password',
    'payments-app-password',
    'payments-migrator-password',
  ]);
  expect(made['admin-accounts']).toBe(ACCOUNT);
  expect(new Set(Object.values(made)).size).toBe(7);
  for (const value of Object.values(made)) expect(output + calls).not.toContain(value); // neither shown nor an argument
});

test('the database is ready and migrated before the new version starts', () => {
  const { calls } = instance().deploy();
  // the worker of before would send each event to the DLQ once the ledger is migrated (ADR 0017)
  const order = ['init-rds.mjs', 'compose stop ledger-worker', './migrate.sh', 'compose up', 'image prune'].map(step =>
    calls.indexOf(step),
  );
  expect(order).not.toContain(-1);
  expect(order).toEqual([...order].sort((a, b) => a - b));
});

test('second deployment: the same secrets', () => {
  const { deploy, secrets } = instance();
  deploy();
  const before = secrets();
  expect(deploy().status).toBe(0);
  expect(secrets()).toEqual(before);
});

test('a secret that cannot be stored stops everything before the database is touched', () => {
  const { status, calls } = instance().deploy({ FAIL_PUT: '1' });
  expect(status).not.toBe(0);
  expect(calls).not.toContain('docker');
});

test('a migration that fails gives the worker of before its work back, and starts nothing new', () => {
  const { status, calls } = instance().deploy({ MIGRATION_STATUS: '1' });
  expect(status).not.toBe(0);
  expect(calls.indexOf('compose start ledger-worker')).toBeGreaterThan(calls.indexOf('./migrate.sh'));
  expect(calls).not.toContain('compose up');
});
