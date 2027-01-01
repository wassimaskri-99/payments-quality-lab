// @ts-check
import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import prettier from 'eslint-config-prettier';
import globals from 'globals';

// The dependencies that no import shows (docs/architecture.md, "Enforced"). Proved in tests/architecture/guards.spec.ts.
const forbid = (names, message) => names.map(name => ({ name, message }));
const NETWORK_AND_STORAGE = forbid(
  ['fetch', 'XMLHttpRequest', 'localStorage', 'sessionStorage'],
  'Only an adapter of infrastructure/ talks to the outside world.',
);
const TIME_AND_PLACE = forbid(
  ['process', 'crypto', 'performance', 'setTimeout', 'setInterval', 'setImmediate', 'window', 'document', 'location'],
  'Ask for it through a port or the constructor.',
);
const ENVIRONMENT = { object: 'process', property: 'env', message: 'Only main/ reads the environment, once.' };
const TESTS = ['apps/**/*.spec.ts'];

export default tseslint.config(
  {
    ignores: [
      '.dependency-cruiser.cjs',
      'node_modules/',
      'tests/karate/',
      'playwright-report/',
      'test-results/',
      'reports/',
      'pacts/',
      '.stryker-tmp/',
      'apps/*/dist/',
      'apps/*/.angular/',
      'apps/*/node_modules/',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.strict,
  ...tseslint.configs.stylistic,
  {
    rules: {
      eqeqeq: ['error', 'always'],
      'no-console': ['error', { allow: ['log', 'error'] }],
      'max-lines-per-function': ['error', { max: 40, skipBlankLines: true, skipComments: true }],
      complexity: ['error', 10],
      '@typescript-eslint/consistent-type-imports': ['error', { fixStyle: 'inline-type-imports' }],
      '@typescript-eslint/no-explicit-any': 'error',
    },
  },
  {
    files: ['services/*/src/**/*.ts', 'apps/*/src/**/*.ts'],
    ignores: ['services/checkout-client/**', '**/infrastructure/**', ...TESTS],
    rules: { 'no-restricted-globals': ['error', ...NETWORK_AND_STORAGE] },
  },
  {
    files: ['services/*/src/**/*.ts'],
    ignores: ['services/*/src/main/**'],
    rules: { 'no-restricted-properties': ['error', ENVIRONMENT] },
  },
  {
    files: ['services/*/src/{domain,application}/**/*.ts', 'apps/*/src/app/{domain,application}/**/*.ts'],
    ignores: TESTS,
    rules: {
      'no-restricted-globals': ['error', ...NETWORK_AND_STORAGE, ...TIME_AND_PLACE],
      'no-restricted-properties': [
        'error',
        ENVIRONMENT,
        { object: 'Date', property: 'now', message: 'The time comes from the Clock.' },
        { object: 'Math', property: 'random', message: 'Ids come from the IdGenerator.' },
      ],
      'no-restricted-syntax': [
        'error',
        {
          selector: "NewExpression[callee.name='Date'][arguments.length=0]",
          message: 'The time comes from the Clock.',
        },
      ],
      'no-restricted-imports': [
        'error',
        { paths: ['node:crypto', 'crypto'].map(name => ({ name, allowImportNames: ['createHash'] })) },
      ],
    },
  },
  {
    // Angular pages can be classes without a member
    files: ['apps/**/*.ts'],
    rules: { '@typescript-eslint/no-extraneous-class': ['error', { allowWithDecorator: true }] },
  },
  {
    files: ['apps/*/*.mjs'],
    languageOptions: { globals: globals.node },
  },
  {
    // scripts/*.mjs and infra/aws/*.mjs are plain Node scripts (console, process)
    files: ['scripts/**/*.mjs', 'infra/**/*.mjs'],
    languageOptions: { globals: globals.node },
  },
  {
    // tests: long describe blocks are normal; `any` only where Playwright fixtures are untyped
    files: ['tests/**/*.ts', 'apps/**/*.spec.ts'],
    rules: {
      'max-lines-per-function': 'off',
      '@typescript-eslint/no-explicit-any': 'warn',
      '@typescript-eslint/no-non-null-assertion': 'off',
    },
  },
  prettier,
);
