import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { expect, test } from '@playwright/test';

// scripts/deploy-stack.sh with a docker, an npm and an npx that only write what they are asked: the order is what matters here.
const VOLUME = 'payments-quality-lab_postgres-data';

function deploy(hasVolume: boolean) {
  const bin = mkdtempSync(join(tmpdir(), 'deploy-stack-'));
  const journal = join(bin, 'journal');
  const program = (name: string, body: string) =>
    writeFileSync(join(bin, name), `#!/usr/bin/env bash\n${body}\n`, { mode: 0o755 });
  const write = (name: string) => `echo "${name} $*" >>"${journal}"`;
  program(
    'docker',
    `case "$*" in
       *" config "*) echo '{"volumes":{"postgres-data":{"name":"${VOLUME}"}}}';;
       "volume inspect ${VOLUME}") exit ${hasVolume ? 0 : 1};;
       *" ps -q postgres") echo container-id;;
       *) ${write('docker')};;
     esac`,
  );
  program('npm', write('npm'));
  program('npx', write('npx'));
  writeFileSync(journal, '');
  const { status, stderr } = spawnSync('bash', ['scripts/deploy-stack.sh', 'test'], {
    encoding: 'utf8',
    env: { ...process.env, PATH: [bin, process.env['PATH']].join(delimiter) },
  });
  const calls = readFileSync(journal, 'utf8').split('\n').filter(Boolean);
  rmSync(bin, { recursive: true });
  return { status, stderr, calls };
}

test.describe('scripts/deploy-stack.sh (unit, without Docker)', () => {
  test('the worker starts only once its database is migrated', () => {
    const { status, calls, stderr } = deploy(false);
    expect(status, stderr).toBe(0);
    const starts = calls.filter(call => call.includes(' up '));
    const migration = calls.findIndex(call => call.startsWith('npm ') && call.includes('db:migrate'));
    expect(starts[0]).toMatch(/ postgres$/); // nothing else before the migrations
    expect(starts).toHaveLength(2);
    expect(migration).toBeGreaterThan(calls.indexOf(starts[0]!));
    expect(migration).toBeLessThan(calls.indexOf(starts[1]!));
  });

  test('a database left by another deployment: refused before anything starts, with the command that removes it', () => {
    const { status, calls, stderr } = deploy(true);
    expect(status).toBe(1);
    expect(calls).toEqual([]);
    expect(stderr).toContain(VOLUME);
    expect(stderr).toContain('docker compose --profile kafka --profile db down -v');
  });
});
