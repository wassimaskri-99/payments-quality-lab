import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, expect } from '@playwright/test';

const DAY_MS = 86_400_000;
const FRIDAY = Date.UTC(2026, 11, 18, 2); // 2026-12-18 02:00 UTC
const backup = (daysAgo: number, { service = 'payments', label = '', time = '020000' } = {}) =>
  `${service}-${new Date(FRIDAY - daysAgo * DAY_MS).toISOString().slice(0, 10).replaceAll('-', '')}T${time}Z${label}.dump`;

/** Names left after scripts/db/retention.sh, newest first. */
function keptOf(files: string[]): string[] {
  const dir = mkdtempSync(join(tmpdir(), 'pql-retention-'));
  try {
    for (const file of files) {
      writeFileSync(join(dir, file), '');
      writeFileSync(join(dir, `${file}.sha256`), '');
    }
    execFileSync('scripts/db/retention.sh', [dir, 'payments']);
    const left = readdirSync(dir);
    const dumps = left.filter(f => f.endsWith('.dump'));
    expect(left.filter(f => f.endsWith('.sha256')).sort()).toEqual(dumps.map(f => `${f}.sha256`).sort());
    return dumps.sort().reverse();
  } finally {
    rmSync(dir, { recursive: true });
  }
}

test.describe('Backup retention: 7 daily + 4 weekly (unit)', () => {
  test('60 daily backups: the last 7 days, and the newest of each of the last 4 weeks', () => {
    const files = Array.from({ length: 60 }, (_, day) => backup(day));
    // weeks start on Monday: the newest of the 3 previous weeks are Sundays 12-13 (already daily), 12-06 and 11-29
    expect(keptOf(files)).toEqual([0, 1, 2, 3, 4, 5, 6, 12, 19].map(day => backup(day)));
  });

  test('several backups on one day count as one: the newest is kept', () => {
    const files = [backup(0, { time: '230000' }), backup(0), backup(1)];
    expect(keptOf(files)).toEqual([backup(0, { time: '230000' }), backup(1)]);
  });

  test('old backups are kept when there is nothing newer (the schedule was stopped)', () => {
    expect(keptOf([backup(200), backup(201)])).toEqual([backup(200), backup(201)]);
  });

  test('a week across two years is one week', () => {
    const files = ['payments-20270103T020000Z.dump', 'payments-20261231T020000Z.dump'];
    const older = Array.from({ length: 8 }, (_, i) => `payments-202612${20 - i}T020000Z.dump`);
    // days: 01-03, 12-31, 12-20..12-16; weeks: 12-28, 12-14, 12-07 (newest 12-13)
    expect(keptOf([...files, ...older])).toEqual([...files, ...older.slice(0, 5), older[7]]);
  });

  test('"premigrate" backups have their own limit of 5; other databases are not touched', () => {
    const premigrate = Array.from({ length: 7 }, (_, day) => backup(day, { label: '-premigrate' }));
    const ledger = backup(300, { service: 'ledger' });
    expect(keptOf([...premigrate, backup(0), ledger])).toEqual(
      [...premigrate.slice(0, 5), backup(0), ledger].sort().reverse(),
    );
  });
});
