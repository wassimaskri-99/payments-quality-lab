import { expect, test } from '@playwright/test';
import { mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { page } from '@support/karate-dashboard/page';
import { readAll } from '@support/karate-dashboard/results';

const step = (status: string, name = 'method get', keyword = 'When', error?: string) => ({
  keyword,
  name,
  result: { status, duration: '2000000', ...(error ? { error_message: error } : {}) },
});

/** What Karate leaves after a run, reduced to what the dashboard reads. */
function aRun(target: string, folder: string, { failed = 0, date = '2026-12-25 04:03:37 PM' } = {}) {
  const dir = join(target, folder);
  mkdirSync(dir, { recursive: true });
  const summary = { resultDate: date, elapsedTime: 1500, scenariosPassed: 2, scenariosfailed: failed };
  writeFileSync(join(dir, 'karate-summary-json.txt'), JSON.stringify(summary));
  return (file: string, content: unknown) => writeFileSync(join(dir, file), JSON.stringify(content));
}

const aFeature = (elements: object[]) => [
  { name: 'x', description: 'Pay-ins\nmore', uri: 'payments/payins.feature', elements },
];

test.describe('Karate dashboard (unit)', () => {
  test('nothing was ever run: it says so, and never that all is well', () => {
    const html = page(readAll(test.info().outputPath('none')), '.');
    expect(html).toContain('Aucun résultat');
    expect(html).not.toContain('Tous les scénarios passent');
  });

  test('a green run: figures of each suite, answers of the contract seen and never seen', () => {
    const target = test.info().outputPath();
    const write = aRun(target, 'karate-reports');
    write('payments.payins.json', aFeature([{ type: 'scenario', name: 'pays', line: '9', steps: [step('passed')] }]));
    const answers = { seen: ['GET /payins -> 200'], unseen: ['GET /payins -> 503'], violations: [] };
    write('contract-answers.json', answers);
    const all = readAll(target);
    expect(all[0]?.features).toEqual([
      {
        name: 'Pay-ins',
        file: 'payments/payins.feature',
        report: 'karate-reports/payments.payins.html',
        scenarios: [{ name: 'pays', line: '9', ms: 2 }],
      },
    ]);
    const html = page(all, '../target');
    expect(html).toContain('Tous les scénarios passent');
    expect(html).toContain('4 suites n’ont pas encore été lancées');
    expect(html).toContain('(50 %)');
    expect(html).toContain('href="../target/karate-reports/payments.payins.html"');
  });

  test('a failure in the Background belongs to its scenario, with the step that is the cause', () => {
    const target = test.info().outputPath();
    const write = aRun(target, 'karate-reports-refunds', { failed: 1 });
    const background = [
      step('failed', "call read('x')", '*', 'x failed'),
      step('failed', 'status 201', '> Then', '<b>'),
    ];
    const elements = [
      { type: 'background', name: '', line: '3', steps: background },
      { type: 'scenario', name: 'refunds', line: '9', steps: [step('skipped')] },
      { type: 'scenario', name: 'other', line: '20', steps: [step('passed')] },
    ];
    write('payments.refunds.json', aFeature(elements));
    const all = readAll(target);
    const [first, second] = all[2]?.features[0]?.scenarios ?? [];
    expect(first?.failure).toEqual({ step: 'Then status 201', message: '<b>' });
    expect(second).not.toHaveProperty('failure');
    const html = page(all, '.');
    expect(html).toContain('1 scénario en échec');
    expect(html).toContain('payments/payins.feature:9');
    expect(html).toContain('<pre>&#60;b&#62;</pre>');
  });

  test('all scenarios pass but one answer is outside the contract: the run is red', () => {
    const target = test.info().outputPath();
    const violations = ['GET /payins -> 418: status not declared'];
    aRun(target, 'karate-reports')('contract-answers.json', { seen: [], unseen: [], violations });
    const html = page(readAll(target), '.');
    expect(html).toContain('1 réponse hors contrat');
    expect(html).toContain('En échec');
    expect(html).not.toContain('Tous les scénarios passent');
  });

  test('a run that did not finish is red, even with a green run before it', () => {
    const target = test.info().outputPath();
    aRun(target, 'karate-reports');
    writeFileSync(join(target, '.started-default'), '');
    const at = (file: string, seconds: number) => utimesSync(join(target, file), seconds, seconds);
    at('karate-reports/karate-summary-json.txt', 1000);
    at('.started-default', 2000);
    const html = page(readAll(target), '.');
    expect(html).toContain('1 suite pas terminée');
    expect(html).toContain('la suite n’a pas terminé');
    expect(html).not.toContain('Tous les scénarios passent');
    at('.started-default', 500);
    expect(page(readAll(target), '.')).toContain('Tous les scénarios passent');
  });

  test('history: the folders kept by Karate, oldest first, never those of another suite', () => {
    const target = test.info().outputPath();
    aRun(target, 'karate-reports', { date: '2026-12-25 04:03:37 PM' });
    aRun(target, 'karate-reports_1798147220626', { date: '2026-12-24 10:20:06 PM', failed: 2 });
    aRun(target, 'karate-reports-kafka_1798147861695');
    const [api, , , kafka] = readAll(target);
    expect(api?.history.map(({ failed }) => failed)).toEqual([2, 0]);
    expect(kafka?.history).toHaveLength(1);
  });
});
