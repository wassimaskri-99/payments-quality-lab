import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { expect, test } from '@playwright/test';
import { loadWorkerConfig } from '@ledger-worker/main/config';
import type { PayerId } from '@payments-api/domain/payer/value-objects';
import { type PayinOutcome, settlePayin } from '@payments-api/domain/payin/payin';
import { acknowledgeRefund, type Refund, refuseRefund } from '@payments-api/domain/refund/refund';
import { DomainError } from '@payments-api/domain/shared/domain-error';
import { loadConfig } from '@payments-api/main/config';
import yaml from 'js-yaml';
import { aPayin } from '@support/payment-events';
import { aRefund } from '@support/suites/refund-repository.suite';
import { anAdmin } from '@support/suites/session-storage.suite';

// docs/flows.md is read when something is broken: a state, a topic or a file that no longer exists would send the reader the
// wrong way. What it names is compared here with the code and the contracts; its sentences are for the review.

const PAGE = 'docs/flows.md';
const page = readFileSync(PAGE, 'utf8');

type Schema = Readonly<Record<string, unknown>>;
interface EventSchema {
  readonly properties: Readonly<Record<'payin' | 'refund', { readonly properties: { status: { enum: string[] } } }>>;
}
const eventSchema = JSON.parse(readFileSync('contracts/events/payment-event.schema.json', 'utf8')) as EventSchema;
const api = yaml.load(readFileSync('contracts/payments-api.yaml', 'utf8')) as {
  components: { schemas: Record<string, { properties: Record<string, Schema> }> };
};

const filesIn = (directory: string): readonly string[] =>
  readdirSync(directory, { withFileTypes: true, recursive: true })
    .filter(entry => entry.isFile() && !/node_modules|\/(dist|target|\.angular)(\/|$)/.test(entry.parentPath))
    .map(entry => join(entry.parentPath, entry.name));

/** The values between backquotes that match, each one once. */
const named = (pattern: RegExp): readonly string[] => [
  ...new Set([...page.matchAll(/`([^`\n]+)`/g)].map(([, value]) => value!).filter(value => pattern.test(value))),
];

/** "A -> B" for each arrow of the state diagram under this title, without its start and its ends. */
function drawn(title: string): readonly string[] {
  const [, diagram = ''] =
    new RegExp(`### ${title}\\n+\`\`\`mermaid\\nstateDiagram-v2\\n([\\s\\S]*?)\`\`\``).exec(page) ?? [];
  return [...diagram.matchAll(/^\s*(\w+) --> (\w+)/gm)].map(([, from, to]) => `${from} -> ${to}`).sort();
}

/** The status after the change, undefined when the domain refuses it. */
function after(change: () => { readonly status: string }): string | undefined {
  try {
    return change().status;
  } catch (error) {
    if (error instanceof DomainError) return undefined;
    throw error;
  }
}

/** Every change that the domain accepts, whatever is tried from each status. */
function accepted(statuses: readonly string[], changesFrom: (status: string) => readonly (() => { status: string })[]) {
  const all = statuses.flatMap(from =>
    changesFrom(from)
      .map(after)
      .filter(to => to !== undefined)
      .map(to => `${from} -> ${to}`),
  );
  return [...new Set(all)].sort();
}

const NOW = new Date('2026-12-25T10:00:00.000Z');
const RESULTS: readonly PayinOutcome[] = [{ status: 'SUCCEEDED' }, { status: 'FAILED' }];
const payin = aPayin('usr_0123456789ab' as PayerId, NOW);

test.describe('docs/flows.md says what the code does', () => {
  const errorCodes = api.components.schemas['Error']!.properties['code']!['enum'] as string[];

  test('the states of a pay-in and their transitions', () => {
    const { status } = eventSchema.properties.payin.properties;
    const transitions = accepted(status.enum, from =>
      RESULTS.map(result => () => settlePayin({ ...payin, status: from as typeof payin.status }, result, NOW)),
    );
    expect(transitions.length).toBeGreaterThan(0);
    expect(drawn('States of a pay-in')).toEqual(transitions);
  });

  test('the states of a refund and their transitions', () => {
    const { status } = eventSchema.properties.refund.properties;
    const refund = aRefund(payin, anAdmin(), { createdAt: NOW });
    const transitions = accepted(status.enum, from => {
      const current: Refund = { ...refund, status: from as Refund['status'] };
      const told = [undefined, ...RESULTS].map(
        result => () => acknowledgeRefund(current, { providerRefundId: 'refund_m_1', ...(result && { result }) }, NOW),
      );
      return [...told, () => refuseRefund(current, NOW)];
    });
    expect(transitions.length).toBeGreaterThan(0);
    expect(drawn('States of a refund')).toEqual(transitions);
  });

  test('the topics: the one of both services, and its dead letters', () => {
    const topic = loadConfig({ KAFKA_BROKERS: 'broker:9092' }).kafka!.topic;
    expect(loadWorkerConfig({}).kafka.topic).toBe(topic);
    const suffix = /sourceTopic\}(\.\w+)`/.exec(
      readFileSync('services/ledger-worker/src/infrastructure/kafka/kafka-dead-letter-publisher.ts', 'utf8'),
    )?.[1];
    expect([...new Set(page.match(/\bpayments\.events[.\w]*\b/g))].sort()).toEqual([topic, `${topic}${suffix}`]);
  });

  test('the event types that announce a result or move money', () => {
    const sources = [
      'services/payments-api/src/domain/payment-event/payment-event.ts',
      'services/ledger-worker/src/domain/ledger.ts',
    ].map(file => readFileSync(file, 'utf8'));
    const inTheCode = new Set(sources.join('\n').match(/\bPAYIN_[A-Z]+_[A-Z]+\b/g));
    expect(inTheCode.size).toBeGreaterThan(0);
    expect(new Set(named(/^PAYIN_[A-Z]+_[A-Z]+$/).filter(code => !errorCodes.includes(code)))).toEqual(inTheCode);
  });

  test('the alerts of the dashboard, each one in the table', () => {
    const { items } = api.components.schemas['Dashboard']!.properties['alerts'] as { items: { enum: string[] } };
    const [, table = ''] = /\| Alert \| Raised when \|\n([\s\S]*?)\n\n/.exec(page) ?? [];
    expect([...table.matchAll(/^\| `(\w+)`/gm)].map(([, alert]) => alert).sort()).toEqual([...items.enum].sort());
  });

  test('the errors told with their status are those of the contract', () => {
    const told = named(/^\d{3} [A-Z_]+$/).map(answer => answer.slice(4));
    expect(told.length).toBeGreaterThan(0);
    expect(told.filter(code => !errorCodes.includes(code))).toEqual([]);
  });
});

test.describe('docs/flows.md names what exists', () => {
  test('each file, from tests/ or from the root', () => {
    const files = named(/^[\w./-]+\.(ts|feature|yaml|json)$/);
    expect(files.length).toBeGreaterThan(0);
    expect(files.filter(file => !existsSync(join('tests', file)) && !existsSync(file))).toEqual([]);
  });

  test('each class, function and constraint', () => {
    const sources = ['services', 'apps']
      .flatMap(filesIn)
      .filter(file => /\.(ts|sql)$/.test(file) && !file.endsWith('.spec.ts'))
      .map(file => readFileSync(file, 'utf8'))
      .join('\n');
    const symbols = named(/^([A-Z][a-z]+([A-Z][a-z]+)+|[a-z]+([A-Z][a-z]+)+|(uq|pk)_\w+)$/);
    expect(symbols.length).toBeGreaterThan(0);
    expect(symbols.filter(symbol => !new RegExp(`\\b${symbol}\\b`).test(sources))).toEqual([]);
  });

  test('each link: the file, and the title in this page', () => {
    const slug = (title: string) =>
      title
        .toLowerCase()
        .replace(/[^\w -]/g, '')
        .replaceAll(' ', '-');
    const titles = [...page.matchAll(/^#+ (.+)$/gm)].map(([, title]) => `#${slug(title!)}`);
    const links = [...page.matchAll(/\]\(([^)\s]+)\)/g)].map(([, target]) => target!);
    expect(links.length).toBeGreaterThan(0);
    const broken = links.filter(target =>
      target.startsWith('#') ? !titles.includes(target) : !existsSync(join(dirname(PAGE), target)),
    );
    expect(broken).toEqual([]);
  });

  test('each use case that changes something', () => {
    const useCases = filesIn('services/payments-api/src/application/use-cases')
      .map(file => readFileSync(file, 'utf8'))
      .flatMap(source => [...source.matchAll(/^export class (\w+)/gm)].map(([, name]) => name!));
    const flows = useCases.filter(name =>
      /^(CreatePayin|CreateRefund|Catch|Receive|Reconcile|Relay|SyncAdmins)/.test(name),
    );
    expect(flows.length).toBeGreaterThan(0);
    expect(flows.filter(name => !page.includes(`\`${name}\``))).toEqual([]);
  });
});
