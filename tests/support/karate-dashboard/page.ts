// One page, no library, nothing loaded from outside: it opens from the disk and from the artifact of the CI.
import type { Answers, Feature, ModeResults, Run, Scenario } from './results';
import { STYLE } from './style';

const escaped = (text: string) => text.replace(/[&<>"']/g, char => `&#${char.charCodeAt(0)};`);
const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count > 1 ? many : one}`;
const duration = (ms: number) => (ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1).replace('.', ',')} s`);
const WHEN = new Intl.DateTimeFormat('fr-FR', { dateStyle: 'medium', timeStyle: 'short' });
/** The script of the page adds "il y a 5 minutes". */
const when = (at: Date) => `<time datetime="${at.toISOString()}">${WHEN.format(at)}</time>`;
const sum = <T>(items: readonly T[], value: (item: T) => number) =>
  items.reduce((total, item) => total + value(item), 0);
const ICON = { ok: '✓', ko: '✕', none: '–' } as const;
type State = keyof typeof ICON;
const badge = (state: State, text: string) =>
  `<span class="badge ${state}"><b aria-hidden="true">${ICON[state]}</b> ${text}</span>`;

const lastRun = ({ history }: ModeResults): Run | undefined => history.at(-1);
const stateOf = (results: ModeResults): State => {
  const run = lastRun(results);
  if (results.unfinished) return 'ko';
  if (!run) return 'none';
  return run.failed > 0 || results.answers.violations.length > 0 ? 'ko' : 'ok';
};
const failuresOf = ({ features }: ModeResults) =>
  features.flatMap(feature =>
    feature.scenarios.filter(({ failure }) => failure).map(scenario => ({ feature, scenario })),
  );

export function page(all: readonly ModeResults[], linkTo: string): string {
  const parts = [verdict(all), modes(all), failures(all), routes(all), history(all), scenarios(all, linkTo)];
  return `<!doctype html>
<html lang="fr">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${all.some(mode => stateOf(mode) === 'ko') ? '✕' : '✓'} Tests Karate</title>
<style>${STYLE}</style>
</head>
<body><main>${parts.join('\n')}</main><script>${SCRIPT}</script></body>
</html>
`;
}

/** What is wrong, in words: empty = all is well, or nothing was run. */
function problemsOf(all: readonly ModeResults[], failed: number): string[] {
  const unfinished = all.filter(mode => mode.unfinished).length;
  const violations = sum(all, ({ answers }) => answers.violations.length);
  return [
    ...(failed ? [plural(failed, 'scénario en échec', 'scénarios en échec')] : []),
    ...(unfinished ? [plural(unfinished, 'suite pas terminée', 'suites pas terminées')] : []),
    ...(violations ? [plural(violations, 'réponse hors contrat', 'réponses hors contrat')] : []),
  ];
}

function verdict(all: readonly ModeResults[]): string {
  const runs = all.flatMap(mode => lastRun(mode) ?? []).sort((a, b) => b.at.getTime() - a.at.getTime());
  const passed = sum(runs, run => run.passed);
  const failed = sum(runs, run => run.failed);
  const problems = problemsOf(all, failed);
  const calm = runs.length ? (['ok', 'Tous les scénarios passent'] as const) : (['none', 'Aucun résultat'] as const);
  const [state, title] = problems.length ? (['ko', problems.join(', ')] as const) : calm;
  const latest = runs[0] ? ` Dernier lancement : ${when(runs[0].at)}.` : '';
  return `<header class="verdict ${state}">
<p class="eyebrow">Payments Quality Lab · tests Karate de l’API</p>
<h1><span aria-hidden="true">${ICON[state]}</span> ${title}</h1>
<p>${plural(passed, 'scénario réussi', 'scénarios réussis')} sur ${passed + failed}.${latest}${neverRun(all)}</p>
</header>`;
}

function neverRun(all: readonly ModeResults[]): string {
  const count = all.filter(mode => !lastRun(mode) && !mode.unfinished).length;
  if (count === 0) return '';
  return count > 1 ? ` ${count} suites n’ont pas encore été lancées.` : ' 1 suite n’a pas encore été lancée.';
}

const modes = (all: readonly ModeResults[]) =>
  `<section aria-label="Suites" class="modes">${all.map(modeCard).join('')}</section>`;

function modeCard(results: ModeResults): string {
  const { mode } = results;
  const run = lastRun(results);
  const state = stateOf(results);
  const label = results.unfinished ? 'Pas terminée' : { ok: 'Réussie', ko: 'En échec', none: 'Pas lancée' }[state];
  const figures = run
    ? `<p class="figure">${run.passed}<small> / ${run.passed + run.failed}</small></p><p class="quiet">${when(run.at)} · ${duration(run.ms)}</p>`
    : '<p class="figure">–</p><p class="quiet">Aucun lancement sur cette machine</p>';
  return `<article class="card"><h2>${mode.title}</h2><p>${badge(state, label)}</p>
<p class="quiet">${mode.about}</p>${figures}<code>npm run ${mode.script}</code></article>`;
}

function failures(all: readonly ModeResults[]): string {
  const cards = all.flatMap(results => [
    ...(results.unfinished ? [unfinishedCard(results)] : []),
    ...failuresOf(results).map(({ feature, scenario }) => failureCard(results, feature, scenario)),
    ...results.answers.violations.map(
      answer =>
        `<li><h3>Réponse hors contrat</h3><p class="quiet">${results.mode.title}</p><pre>${escaped(answer)}</pre></li>`,
    ),
  ]);
  if (cards.length === 0) return '';
  return `<section><h2>À corriger</h2><ul class="failures">${cards.join('')}</ul></section>`;
}

const unfinishedCard = ({ mode }: ModeResults) => `<li><h3>${mode.title} : la suite n’a pas terminé</h3>
<p>Un service, un port ou la compilation a bloqué le lancement. Les chiffres affichés viennent du lancement d’avant.</p>
<p>Relancer et lire la fin du terminal : <code>npm run ${mode.script}</code></p></li>`;

const failureCard = (
  { mode }: ModeResults,
  feature: Feature,
  { name, line, failure }: Scenario,
) => `<li><h3>${escaped(name)}</h3>
<p class="quiet">${mode.title} · <code>${escaped(feature.file)}:${line}</code></p>
<p>Étape : <code>${escaped(failure?.step ?? '')}</code></p><pre>${escaped(failure?.message ?? '')}</pre></li>`;

/** "GET /payins -> 200" of every suite, one line for each route. */
function routes(all: readonly ModeResults[]): string {
  const seen = new Set(all.flatMap(({ answers }) => answers.seen));
  const declared = [
    ...new Set([...seen, ...all.flatMap(({ answers }: { answers: Answers }) => answers.unseen)]),
  ].sort();
  if (declared.length === 0) return '';
  const routeOf = (answer: string) => answer.split(' -> ')[0] ?? answer;
  const names = [...new Set(declared.map(routeOf))].sort(byPath);
  const rows = names.map(route =>
    routeRow(
      route,
      declared.filter(answer => routeOf(answer) === route),
      seen,
    ),
  );
  const share = Math.round((seen.size / declared.length) * 100);
  return `<section><h2>Réponses de l’API vérifiées</h2>
<p class="quiet">Le contrat OpenAPI annonce ${declared.length} réponses. Les derniers lancements en ont vu <b>${seen.size}</b> (${share} %).</p>
<div class="meter" role="img" aria-label="${share} % des réponses vues"><span style="width:${share}%"></span></div>
<p class="legend"><span class="code seen">✓ 200</span> vue et conforme <span class="code">503</span> annoncée, jamais vue par Karate</p>
<div class="scroll"><table><thead><tr><th>Route</th><th>Réponses</th><th class="number">Vues</th></tr></thead><tbody>${rows.join('')}</tbody></table></div></section>`;
}

const pathOf = (route: string) => route.split(' ')[1] ?? '';
const byPath = (a: string, b: string) => pathOf(a).localeCompare(pathOf(b)) || a.localeCompare(b);

function routeRow(route: string, answers: readonly string[], seen: ReadonlySet<string>): string {
  const [method = '', path = ''] = route.split(' ');
  const codes = answers.map(answer => {
    const code = answer.split(' -> ')[1] ?? '';
    return seen.has(answer) ? `<span class="code seen">✓ ${code}</span>` : `<span class="code">${code}</span>`;
  });
  const count = answers.filter(answer => seen.has(answer)).length;
  return `<tr><th scope="row"><b class="method">${method}</b> <code>${escaped(path)}</code></th><td>${codes.join(' ')}</td><td class="number">${count} / ${answers.length}</td></tr>`;
}

function history(all: readonly ModeResults[]): string {
  const charts = all.filter(({ history: runs }) => runs.length > 1).map(historyChart);
  if (charts.length === 0) return '';
  return `<section><h2>Derniers lancements</h2>
<p class="legend"><span class="key ok"></span> réussis <span class="key ko"></span> en échec. Une barre par lancement, le plus récent à droite.</p>
<div class="charts">${charts.join('')}</div></section>`;
}

function historyChart({ mode, history: runs }: ModeResults): string {
  const top = Math.max(...runs.map(({ passed, failed }) => passed + failed), 1);
  const bars = runs.map(({ at, passed, failed, ms }) => {
    const text = `${WHEN.format(at)} : ${passed} réussis, ${failed} en échec, ${duration(ms)}`;
    const ko = failed ? `<i class="ko" style="height:max(4px,${(failed / top) * 100}%)"></i>` : '';
    const ok = passed ? `<i class="ok" style="height:${(passed / top) * 100}%"></i>` : '';
    return `<li tabindex="0" aria-label="${text}" data-tip="${text}">${ko}${ok}</li>`;
  });
  return `<figure><figcaption>${mode.title} <span class="quiet">${plural(runs.length, 'lancement')}, ${top} scénarios au plus</span></figcaption><ol class="bars">${bars.join('')}</ol></figure>`;
}

function scenarios(all: readonly ModeResults[], linkTo: string): string {
  const suites = all.filter(({ features }) => features.length > 0);
  if (suites.length === 0) return '';
  const options = suites.map(({ mode }) => `<option value="${mode.id}">${mode.title}</option>`);
  return `<section><h2>Tous les scénarios</h2>
<div class="filters"><label>Chercher <input type="search" id="search" placeholder="refund, 401, idempotency…"></label>
<label>Suite <select id="mode"><option value="">Toutes</option>${options.join('')}</select></label>
<label class="check"><input type="checkbox" id="failed"> Échecs seulement</label></div>
<p id="count" role="status" class="quiet"></p>
${suites.flatMap(({ mode, features }) => features.map(feature => featureBlock(mode.id, mode.title, feature, linkTo))).join('')}</section>`;
}

function featureBlock(
  id: string,
  title: string,
  { name, file, report, scenarios: list }: Feature,
  linkTo: string,
): string {
  const failed = list.filter(({ failure }) => failure).length;
  const state = failed ? badge('ko', plural(failed, 'échec')) : badge('ok', String(list.length));
  const rows = list.map(({ name: text, ms, failure }) => {
    const mark = failure ? '<b class="ko" title="Échec">✕</b>' : '<b class="ok" title="Réussi">✓</b>';
    return `<li data-failed="${failure ? 1 : 0}">${mark}<span>${escaped(text)}</span><span class="number quiet">${duration(ms)}</span></li>`;
  });
  return `<details data-mode="${id}"${failed ? ' open' : ''}><summary><span class="name">${escaped(name)}</span>${state}</summary>
<p class="quiet">${title} · <code>${escaped(file)}</code> · <a href="${escaped(`${linkTo}/${report}`)}">chaque étape, requête et réponse</a></p><ol>${rows.join('')}</ol></details>`;
}

const SCRIPT = `
const ago = new Intl.RelativeTimeFormat('fr', { numeric: 'auto' });
const units = [['day', 86400], ['hour', 3600], ['minute', 60]];
for (const time of document.querySelectorAll('time')) {
  const seconds = (Date.parse(time.dateTime) - Date.now()) / 1000;
  const [unit, size] = units.find(([, size]) => Math.abs(seconds) >= size) ?? units[2];
  time.append(seconds > -60 ? ' (à l’instant)' : ' (' + ago.format(Math.round(seconds / size), unit) + ')');
}
const [search, mode, failed, count] = ['search', 'mode', 'failed', 'count'].map(id => document.getElementById(id));
function filter() {
  const words = search.value.toLowerCase().split(/\\s+/).filter(Boolean);
  let shown = 0;
  for (const block of document.querySelectorAll('details')) {
    const title = block.querySelector('summary').textContent.toLowerCase();
    let here = 0;
    for (const row of block.querySelectorAll('li')) {
      const text = title + ' ' + row.textContent.toLowerCase();
      row.hidden = (failed.checked && row.dataset.failed !== '1') || !words.every(word => text.includes(word));
      here += row.hidden ? 0 : 1;
    }
    block.hidden = here === 0 || (mode.value !== '' && mode.value !== block.dataset.mode);
    if (!block.hidden) shown += here;
    if (words.length > 0 && !block.hidden) block.open = true;
  }
  count.textContent = shown + (shown > 1 ? ' scénarios' : ' scénario');
}
if (search) {
  for (const input of [search, mode, failed]) input.addEventListener('input', filter);
  filter();
}
`;
