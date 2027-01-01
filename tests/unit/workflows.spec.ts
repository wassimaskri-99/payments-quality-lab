import { readdirSync, readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { load } from 'js-yaml';

const DIRECTORY = '.github/workflows';

interface Step {
  readonly uses?: string;
  readonly with?: Readonly<Record<string, unknown>>;
}
interface Workflow {
  readonly permissions?: Readonly<Record<string, string>>;
  readonly jobs: Readonly<Record<string, { readonly uses?: string; readonly steps?: readonly Step[] }>>;
}

for (const file of readdirSync(DIRECTORY)) {
  const workflow = load(readFileSync(`${DIRECTORY}/${file}`, 'utf8')) as Workflow;
  const steps = Object.values(workflow.jobs).flatMap(job => job.steps ?? []);
  const uses = [...steps, ...Object.values(workflow.jobs)].flatMap(({ uses: action }) => action ?? []);

  test(`${file}: each action is pinned to a commit, a tag can move`, () => {
    const moving = uses.filter(action => !action.startsWith('./') && !/@[0-9a-f]{40}$/.test(action));
    expect(moving).toEqual([]);
  });

  test(`${file}: the token only reads, a job asks for more by itself`, () => {
    expect(workflow.permissions).toEqual({ contents: 'read' });
  });

  test(`${file}: no step after the checkout can use its token`, () => {
    const kept = steps.filter(
      step => step.uses?.startsWith('actions/checkout@') && step.with?.['persist-credentials'] !== false,
    );
    expect(kept).toEqual([]);
  });
}
