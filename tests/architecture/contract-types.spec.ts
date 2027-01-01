import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test } from '@playwright/test';
import yaml from 'js-yaml';
import ts from 'typescript';

// The contracts are the only source of truth, but TypeScript types repeat them by hand on both sides. Here the compiler compares
// each of them with the schema it repeats: a field renamed, a new status or a field that is not always there breaks this test.
// A field that the contract has and the type leaves out is fine: nobody reads it.

type Schema = Readonly<Record<string, unknown>>;

const read = (file: string) => yaml.load(readFileSync(`contracts/${file}`, 'utf8')) as Schema; // JSON is YAML
const schemasOf = (file: string) => (read(file).components as { schemas: Record<string, Schema> }).schemas;

/** The namespaces of the generated file, one per contract. */
const CONTRACTS: Readonly<Record<string, Readonly<Record<string, Schema>>>> = {
  Api: schemasOf('payments-api.yaml'),
  Ledger: schemasOf('ledger-view.yaml'),
  Events: { PaymentEvent: read('events/payment-event.schema.json') },
};

/** The TypeScript type of a schema; what the contracts do not use is refused, never ignored. */
function typeOf(schema: Schema): string {
  const { $ref: ref, enum: values, type, items, properties = {}, required = [] } = schema;
  if (typeof ref === 'string') return ref.slice(ref.lastIndexOf('/') + 1);
  if (Array.isArray(values)) return values.map(value => JSON.stringify(value)).join(' | ');
  if (type === 'array') return `(${typeOf(items as Schema)})[]`;
  if (type === 'object') {
    const fields = Object.entries(properties as Record<string, Schema>).map(
      ([name, field]) => `${name}${(required as string[]).includes(name) ? '' : '?'}: ${typeOf(field)}`,
    );
    return `{ ${fields.join('; ')} }`;
  }
  const simple = { string: 'string', integer: 'number', number: 'number' }[String(type)];
  if (!simple) throw new Error(`No type for ${JSON.stringify(schema)}`);
  return simple;
}

const CONTRACT_TYPES = Object.entries(CONTRACTS)
  .map(([name, schemas]) => {
    const types = Object.entries(schemas).map(([schema, content]) => `export type ${schema} = ${typeOf(content)};`);
    return `namespace ${name} { ${types.join('\n')} }`;
  })
  .join('\n');

const CLIENT = `import('./services/checkout-client/src/client')`;
const API = './services/payments-api/src';

/** Reads: what the contract allows must fit in the type. Sends: what the type allows must fit in the contract. */
const REPEATED: readonly (readonly [who: string, does: 'reads' | 'sends', type: string, schema: string])[] = [
  ['checkout-client', 'reads', `${CLIENT}.User`, 'Api.User'],
  ['checkout-client', 'reads', `${CLIENT}.Payin`, 'Api.Payin'],
  ['checkout-client', 'reads', `${CLIENT}.Session`, 'Api.Session'],
  ['checkout-client', 'reads', `${CLIENT}.Refund`, 'Api.Refund'],
  ['checkout-client', 'reads', `${CLIENT}.AdminPayin`, 'Api.AdminPayin'],
  ['checkout-client', 'reads', `${CLIENT}.Dashboard`, 'Api.Dashboard'],
  ['checkout-client', 'reads', `${CLIENT}.Page<${CLIENT}.Payin>`, 'Api.PayinPage'],
  ['checkout-client', 'reads', `${CLIENT}.Page<${CLIENT}.User>`, 'Api.UserPage'],
  ['checkout-client', 'reads', `${CLIENT}.Page<${CLIENT}.PayinWithPayer>`, 'Api.AdminPayinPage'],
  ['checkout-client', 'sends', `${CLIENT}.CreateUserInput`, 'Api.CreateUserRequest'],
  ['checkout-client', 'sends', `${CLIENT}.CreateAccountInput`, 'Api.CreateAccountRequest'],
  ['checkout-client', 'sends', `${CLIENT}.ChangePasswordInput`, 'Api.ChangePasswordRequest'],
  ['checkout-client', 'sends', `${CLIENT}.Credentials`, 'Api.CreateSessionRequest'],
  ['checkout-client', 'sends', `${CLIENT}.CreatePayinInput`, 'Api.CreatePayinRequest'],
  ['payments-api', 'sends', `import('${API}/interface/http/presenters/error.presenter').ErrorBody`, 'Api.Error'],
  [
    'payments-api',
    'sends',
    `Pick<import('${API}/application/dto/dashboard.dto').DashboardView, 'alerts'>`,
    `Pick<Api.Dashboard, 'alerts'>`,
  ],
  [
    'payments-api',
    'sends',
    `import('${API}/infrastructure/messaging/payment-event.message').PaymentEventMessage`,
    'Events.PaymentEvent',
  ],
  ['payments-api', 'reads', `import('${API}/application/ports/ledger-reader').LedgerTotals`, 'Ledger.Total'],
  [
    'ledger-worker',
    'sends',
    `Omit<import('./services/ledger-worker/src/domain/ledger').AccountBalance, 'currency'>`,
    `Omit<Ledger.AccountBalance, 'currency'>`, // a string in the domain: the CHECK of the database closes the list
  ],
  [
    'ledger-worker',
    'reads',
    `Omit<import('./services/ledger-worker/src/domain/ledger').PaymentEventFact, 'occurredAt' | 'receivedAt'>`,
    'Events.PaymentEvent',
  ],
];

/** The comparison itself must be able to fail. */
const WRONG: typeof REPEATED = [
  ['a status that the type does not know', 'reads', `{ status: 'CREATED' | 'SUCCEEDED' }`, 'Api.Payin'],
  ['an optional field taken for one that is always there', 'reads', '{ failureCode: string }', 'Api.Payin'],
  ['an optional field that does not exist', 'reads', '{ failureReason?: string }', 'Api.Payin'],
  ['a required field not sent', 'sends', '{ email: string }', 'Api.CreateSessionRequest'],
];

/** One line that compiles only when the type is right, and has no field that the contract does not know. */
const checkOf = ([, does, type, schema]: (typeof REPEATED)[number]): string => {
  const [target, source] = does === 'reads' ? [type, schema] : [schema, type];
  return `[(x: DeepReadonly<${source}>): DeepReadonly<${target}> => x, true satisfies NoOther<${type}, ${schema}>];`;
};

const HELPERS = `
type DeepReadonly<T> = T extends string ? T : T extends object ? { readonly [K in keyof T]: DeepReadonly<T[K]> } : T;
type NoOther<T, Contract> = [Exclude<keyof T, keyof Contract>] extends [never] ? true : false;`;

/** The problems of each line of a file that exists in memory only. */
function compile(lines: readonly string[]): readonly string[] {
  const before = `${CONTRACT_TYPES}${HELPERS}\n`;
  const file = resolve('contract-types.generated.ts');
  const { config } = ts.readConfigFile('tsconfig.json', ts.sys.readFile) as { config: { compilerOptions: object } };
  const { options } = ts.convertCompilerOptionsFromJson(config.compilerOptions, resolve('.'));
  const host = ts.createCompilerHost(options);
  const [exists, open] = [host.fileExists, host.readFile];
  host.fileExists = name => resolve(name) === file || exists(name);
  host.readFile = name => (resolve(name) === file ? before + lines.join('\n') + '\nexport {};' : open(name));
  const program = ts.createProgram([file], { ...options, types: ['node'], noUnusedLocals: false }, host);
  const source = program.getSourceFile(file);
  const problems = [...program.getSyntacticDiagnostics(source), ...program.getSemanticDiagnostics(source)];
  const first = before.split('\n').length - 1;
  return lines.map((_, index) =>
    problems
      .filter(({ start = 0 }) => source?.getLineAndCharacterOfPosition(start).line === first + index)
      .map(({ messageText }) => ts.flattenDiagnosticMessageText(messageText, '\n'))
      .join('\n'),
  );
}

test.describe('Types that repeat a contract', () => {
  let problems: readonly string[];
  test.beforeAll(() => {
    problems = compile([...REPEATED.map(checkOf), ...WRONG.map(checkOf)]);
  });

  REPEATED.forEach(([who, does, type, schema], index) => {
    test(`${who} ${does} ${schema} as ${type.replace(/import\(.*?\)\./g, '')}`, () => {
      expect(problems[index]).toBe('');
    });
  });

  WRONG.forEach(([why], index) => {
    test(`a wrong type is seen: ${why}`, () => {
      expect(problems[REPEATED.length + index]).not.toBe('');
    });
  });
});
