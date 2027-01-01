import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { expect, test } from '@playwright/test';
import { KPI_CATALOGUE as LEDGER_KPIS } from '@ledger-worker/application/ports/metrics';
import { PrometheusMetrics as LedgerMetrics } from '@ledger-worker/infrastructure/prometheus-metrics';
import { KPI_CATALOGUE as API_KPIS } from '@payments-api/application/ports/metrics';
import { PrometheusMetrics as ApiMetrics } from '@payments-api/infrastructure/metrics/prometheus-metrics';
import yaml from 'js-yaml';

// A rule about a metric that does not exist never fires, and nobody is told. Here infra/monitoring/alerts.yml, docs/quality/slo.md
// and docs/runbooks/ are compared with the catalogue and with each other. PromQL itself is not evaluated: no Prometheus here.

interface Rule {
  readonly record?: string;
  readonly alert?: string;
  readonly expr: string;
  readonly labels?: { readonly severity?: string };
  readonly annotations?: { readonly summary?: string; readonly runbook?: string };
}
const { groups } = yaml.load(readFileSync('infra/monitoring/alerts.yml', 'utf8')) as {
  groups: readonly { rules: readonly Rule[] }[];
};
const rules = groups.flatMap(group => group.rules);
const alerts = rules.filter(({ alert }) => alert !== undefined);
const recorded = rules.flatMap(({ record }) => (record === undefined ? [] : [record]));

interface Metric {
  readonly type: string;
  readonly labels: Readonly<Record<string, readonly string[]>>;
}
const CATALOGUE: Readonly<Record<string, Metric>> = { ...API_KPIS, ...LEDGER_KPIS };
/** Written by Prometheus itself for each service it reads. */
const TARGET: Metric = { type: 'gauge', labels: { job: ['payments-api', 'ledger-worker'] } };

/** A histogram is read by its series, the others by their name. */
const metricOf = (series: string): Metric | undefined => {
  if (series === 'up') return TARGET;
  const histogram = CATALOGUE[series.replace(/_(bucket|count|sum)$/, '')];
  return histogram?.type === 'histogram' ? histogram : CATALOGUE[series];
};

/** What is wrong with one `name="a|b"` of a series. */
function labelProblem(series: string, metric: Metric, [, name = '', , value = '']: RegExpMatchArray) {
  if (name === 'le' && series.endsWith('_bucket')) return undefined; // the buckets have their own test
  const known = metric.labels[name];
  if (!known) return `${series}: no label ${name}`;
  const unknown = value.split('|').filter(one => !known.includes(one));
  return unknown.length > 0 ? `${series}: ${name} is never ${unknown.join(', ')}` : undefined;
}

/** Each series of an expression: unknown names, labels and values. */
function problemsOf(expr: string): readonly string[] {
  const withoutGrouping = expr.replace(/\b(by|without|on|ignoring) *\([^)]*\)/g, '');
  const found = withoutGrouping.matchAll(/([a-zA-Z_][\w:]*)(?!\w|:)(\{(?:"[^"]*"|[^}"])*\})?(?! *\()/g);
  const WORDS = ['and', 'or', 'unless', 'bool'];
  const outside = [...found].filter(
    ({ 1: name = '', index }) => !WORDS.includes(name) && !/\[\d*$|\d$/.test(withoutGrouping.slice(0, index)),
  );
  return outside.flatMap(([, series = '', selector = '']) => {
    if (recorded.includes(series)) return [];
    const metric = metricOf(series);
    if (!metric) return [`${series}: not in the catalogue`];
    const labels = [...selector.matchAll(/(\w+)(=~|!~|!=|=)"([^"]*)"/g)];
    return labels.flatMap(label => labelProblem(series, metric, label) ?? []);
  });
}

const sheets = readdirSync('docs/runbooks').filter(file => file !== 'README.md');
const sheet = (file: string) => readFileSync(join('docs/runbooks', file), 'utf8');
const dashboardAlerts: readonly string[] = API_KPIS.dashboard_alerts.labels.alert;
const alertNames = [
  ...new Set(alerts.map(({ alert = '' }) => alert).filter(alert => alert !== 'DashboardAlert')),
  ...dashboardAlerts,
];

test.describe('infra/monitoring/alerts.yml', () => {
  test('every metric, label and label value exists in the catalogue', () => {
    expect(rules.length).toBeGreaterThan(20);
    expect(rules.flatMap(({ expr }) => problemsOf(expr))).toEqual([]);
  });

  for (const [what, expr] of [
    ['a metric', 'sum(rate(payment_total[5m])) > 0'],
    ['a counter read as a histogram', 'payins_total_count > 1'],
    ['a label', 'payins_total{currency="EUR"} > 1'],
    ['a value', 'sum by (status) (payins_total{status=~"SUCCEEDED|PAID"}) > 1'],
    ['a recorded ratio', 'slo:nothing:ratio_rate5m > 1'],
  ] as const) {
    test(`${what} that does not exist is seen`, () => {
      expect(problemsOf(expr)).toHaveLength(1);
    });
  }

  test('every threshold of a duration is a bucket: Prometheus finds nothing in another one', async () => {
    const api = new ApiMetrics();
    api.observe('http_request_duration_seconds', 1, { method: 'POST', route: '/payins', status_class: '2xx' });
    const exposed = (await api.render()) + (await new LedgerMetrics().render());
    const used = rules.flatMap(({ expr }) => [...expr.matchAll(/(\w+_bucket)\{[^}]*le="([^"]+)"/g)]);
    expect(used.length).toBeGreaterThan(0);
    expect(used.filter(([, series, le]) => !new RegExp(`^${series}\\{le="${le}"`, 'm').test(exposed))).toEqual([]);
  });

  test('every alert says how serious it is, what happens, and where its sheet is', () => {
    for (const { alert, labels, annotations } of alerts) {
      expect(['page', 'ticket'], alert).toContain(labels?.severity);
      expect(annotations?.summary, alert).toBeTruthy();
      const name = alert === 'DashboardAlert' ? '{{ $labels.alert }}' : alert;
      expect(annotations?.runbook).toBe(`docs/runbooks/${name}.md`);
    }
  });

  const exprOf = (name: string) => alerts.find(({ alert }) => alert === name)?.expr ?? '';

  test('what the caller did not wait for is a failure: notifications of Mangopay and payments', () => {
    const slow = rules.filter(({ record }) => record?.startsWith('slo:payment_slow:'));
    expect(slow.length).toBeGreaterThan(0);
    for (const expr of [exprOf('WebhookFailing'), ...slow.map(rule => rule.expr)]) {
      expect(expr).toMatch(/_count\{[^}]*status_class=~"[^"]*aborted/);
    }
  });

  test('a caller above its limit: told for each limit, and a failure for the notifications of Mangopay', () => {
    expect(exprOf('CallersRefused')).toContain('rate_limited_total');
    expect(exprOf('WebhookFailing')).toContain('rate_limited_total{limit="webhook"}');
  });

  test('a gap that never comes back to 0 is told, in both directions: the dashboard is silent while payments follow each other', () => {
    expect(exprOf('LedgerGapLasting')).toMatch(/min_over_time\(reconciliation_gap\[30m\]\)\) > 0/);
    expect(exprOf('LedgerGapLasting')).toMatch(/max_over_time\(reconciliation_gap\[30m\]\)\) < 0/);
  });

  test('an instance that no longer reads is told, even when another one still does', () => {
    expect(exprOf('DashboardNotRead')).not.toMatch(/\b(max|min|avg|sum)\b/);
  });

  test('a recorded ratio is used by an alert', () => {
    const used = alerts.map(({ expr }) => expr).join('\n');
    expect(recorded.filter(name => !used.includes(name))).toEqual([]);
  });
});

test.describe('docs/runbooks', () => {
  test('one sheet for each alert, of Prometheus and of the dashboard, and no other', () => {
    expect([...sheets].sort()).toEqual(alertNames.map(name => `${name}.md`).sort());
    const listed = [...sheet('README.md').matchAll(/^\| \[(\w+)\]\(\1\.md\)/gm)].map(([, name]) => name);
    expect(listed.sort()).toEqual([...alertNames].sort());
  });

  for (const file of sheets) {
    test(`${file}: its four parts, and only what exists`, () => {
      const text = sheet(file);
      const titles = [...text.matchAll(/^## (.+)$/gm)].map(([, title]) => title);
      expect(titles).toEqual(["Ce que voit l'utilisateur", 'Confirmer', 'Réparer', 'Vérifier']);
      expect(text.startsWith(`# ${file.replace('.md', '')} — `)).toBe(true);
      const links = [...text.matchAll(/\]\((?!https:)([^)#]+)[^)]*\)/g)].map(([, target = '']) => target);
      expect(links.filter(target => !existsSync(join('docs/runbooks', target)))).toEqual([]);
      const { scripts } = JSON.parse(readFileSync('package.json', 'utf8')) as { scripts: Record<string, string> };
      const commands = [...text.matchAll(/npm run ([\w:]+)/g)].map(([, name = '']) => name);
      expect(commands.filter(name => !(name in scripts))).toEqual([]);
    });
  }

  test('their commands on /metrics find something', async () => {
    const api = new ApiMetrics();
    const http = API_KPIS.http_request_duration_seconds.labels;
    for (const route of http.route)
      for (const method of http.method)
        for (const status_class of http.status_class)
          api.observe('http_request_duration_seconds', 1, { method, route, status_class });
    for (const currency of API_KPIS.reconciliation_gap.labels.currency) api.set('reconciliation_gap', 0, { currency });
    const exposed = { 'payments-api': await api.render(), 'ledger-worker': await new LedgerMetrics().render() };
    const commands = sheets.flatMap(file =>
      [...sheet(file).matchAll(/exec ([\w-]+) wget .*\/metrics \| grep -E '([^']+)'/g)].map(
        ([, service, pattern = '']) => ({ file, service: service as keyof typeof exposed, pattern }),
      ),
    );
    expect(commands.length).toBeGreaterThan(10);
    expect(commands.filter(c => !new RegExp(c.pattern, 'm').test(exposed[c.service]))).toEqual([]);
  });
});

test('docs/quality/slo.md: its metrics and its links exist', () => {
  const page = 'docs/quality/slo.md';
  const text = readFileSync(page, 'utf8');
  const named = [...text.matchAll(/`([a-z]+(?:_[a-z]+)+)(?:\{[^`]*\})?`/g)].map(([, name = '']) => name);
  expect(named.length).toBeGreaterThan(3);
  expect(named.filter(name => !metricOf(name))).toEqual([]);
  const links = [...text.matchAll(/\]\((?!https:)([^)#]+)[^)]*\)/g)].map(([, target = '']) => target);
  expect(links.filter(target => !existsSync(join(dirname(page), target)))).toEqual([]);
});
