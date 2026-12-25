// Reads what the Karate runs left in tests/karate/target: the last run of each mode, and the earlier ones Karate kept aside.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

export const MODES = [
  { id: 'default', title: 'API', about: 'Comptes, paiements, accès, erreurs', script: 'test:karate' },
  {
    id: 'resilience',
    title: 'Pannes',
    about: 'Mangopay lent, en panne ou qui refuse',
    script: 'test:karate:resilience',
  },
  { id: 'refunds', title: 'Remboursements', about: 'Un admin rend l’argent', script: 'test:karate:refunds' },
  { id: 'kafka', title: 'Kafka', about: 'De la notification au registre comptable', script: 'test:karate:kafka' },
  {
    id: 'outage',
    title: 'Base en panne',
    about: 'PostgreSQL coupé : 503 partout, puis tout repart',
    script: 'test:karate:outage',
  },
] as const;
export type Mode = (typeof MODES)[number];

export interface Scenario {
  readonly name: string;
  readonly line: string;
  readonly ms: number;
  /** Absent when the scenario passed. */
  readonly failure?: { readonly step: string; readonly message: string };
}

export interface Feature {
  readonly file: string;
  readonly name: string;
  /** Report of Karate for this feature, from the folder of the reports. */
  readonly report: string;
  readonly scenarios: readonly Scenario[];
}

export interface Run {
  readonly at: Date;
  readonly passed: number;
  readonly failed: number;
  readonly ms: number;
}

/** "GET /payins -> 200", compared with the OpenAPI contracts. */
export interface Answers {
  readonly seen: readonly string[];
  readonly unseen: readonly string[];
  readonly violations: readonly string[];
}

export interface ModeResults {
  readonly mode: Mode;
  /** Oldest first, the last run included. Empty: this mode never ran here. */
  readonly history: readonly Run[];
  readonly features: readonly Feature[];
  readonly answers: Answers;
  /** Started by scripts/karate.sh, no result since: a service or the build failed, or it is still running. */
  readonly unfinished: boolean;
}

interface Summary {
  readonly resultDate: string;
  readonly elapsedTime: number;
  readonly scenariosPassed: number;
  readonly scenariosfailed: number;
}
interface Step {
  readonly keyword: string;
  readonly name: string;
  readonly result: { readonly status: string; readonly duration: string | number; readonly error_message?: string };
}
interface Element {
  readonly type: string;
  readonly name: string;
  readonly line: string;
  readonly steps?: readonly Step[];
}
interface CucumberFeature {
  /** The title: Karate puts the path of the file in `name`. */
  readonly description: string;
  readonly uri: string;
  readonly elements?: readonly Element[];
}

const HISTORY = 20;
const SUMMARY = 'karate-summary-json.txt';
const NO_ANSWERS: Answers = { seen: [], unseen: [], violations: [] };

const read = <T>(file: string): T => JSON.parse(readFileSync(file, 'utf8')) as T;
export const reportDir = (mode: Mode) => (mode.id === 'default' ? 'karate-reports' : `karate-reports-${mode.id}`);

export const readAll = (target: string): ModeResults[] => MODES.map(mode => readMode(target, mode));

function readMode(target: string, mode: Mode): ModeResults {
  const name = reportDir(mode);
  const last = join(target, name);
  const answers = join(last, 'contract-answers.json');
  return {
    mode,
    history: runsOf(target, name),
    features: existsSync(join(last, SUMMARY)) ? featuresOf(last, name) : [],
    answers: existsSync(answers) ? read<Answers>(answers) : NO_ANSWERS,
    unfinished: modifiedAt(join(target, `.started-${mode.id}`)) > modifiedAt(join(last, SUMMARY)),
  };
}

const modifiedAt = (file: string) => statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? 0;

/** Karate renames the folder of the run before: karate-reports_1798147220626. */
function runsOf(target: string, name: string): Run[] {
  if (!existsSync(target)) return [];
  const folder = new RegExp(`^${name}(_\\d+)?$`);
  return readdirSync(target)
    .filter(entry => folder.test(entry) && existsSync(join(target, entry, SUMMARY)))
    .map(entry => toRun(read<Summary>(join(target, entry, SUMMARY))))
    .sort((a, b) => a.at.getTime() - b.at.getTime())
    .slice(-HISTORY);
}

const toRun = ({ resultDate, elapsedTime, scenariosPassed, scenariosfailed }: Summary): Run => ({
  at: new Date(resultDate), // time of this machine, as Karate writes it
  passed: scenariosPassed,
  failed: scenariosfailed,
  ms: elapsedTime,
});

function featuresOf(folder: string, name: string): Feature[] {
  return readdirSync(folder)
    .filter(file => file.endsWith('.json') && file !== 'contract-answers.json')
    .flatMap(file => {
      const report = `${name}/${file.replace(/\.json$/, '.html')}`;
      return read<CucumberFeature[]>(join(folder, file)).map(feature => toFeature(feature, report));
    })
    .filter(({ scenarios }) => scenarios.length > 0);
}

const toFeature = ({ description, uri, elements = [] }: CucumberFeature, report: string): Feature => ({
  name: description.split('\n')[0] || uri,
  file: uri,
  report,
  scenarios: scenariosOf(elements),
});

/** The steps of the Background come as an element of their own, before each scenario: they are part of it. */
export function scenariosOf(elements: readonly Element[]): Scenario[] {
  let background: readonly Step[] = [];
  return elements.flatMap(element => {
    if (element.type === 'background') {
      background = element.steps ?? [];
      return [];
    }
    const steps = [...background, ...(element.steps ?? [])];
    background = [];
    return [{ name: element.name, line: element.line, ms: durationOf(steps), ...failureOf(steps) }];
  });
}

/** The steps of a called feature (">") are already in the duration of the call. */
const durationOf = (steps: readonly Step[]): number =>
  steps.reduce((sum, { keyword, result }) => (keyword.startsWith('>') ? sum : sum + Number(result.duration) / 1e6), 0);

function failureOf(steps: readonly Step[]): Pick<Scenario, 'failure'> {
  const failed = steps.filter(({ result }) => result.status === 'failed');
  const step = failed.find(({ keyword }) => keyword.startsWith('>')) ?? failed[0]; // the cause, not the call around it
  if (!step) return {};
  const message = step.result.error_message ?? failed[0]?.result.error_message ?? 'no message';
  return { failure: { step: `${step.keyword.replace(/^>+ ?/, '')} ${step.name}`.trim(), message } };
}
