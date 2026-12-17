// @ts-check
/**
 * Mutation testing (Stryker) on the core of both services: domain + application.
 * Stryker changes the code one small piece at a time (a mutant) and runs the unit tests:
 * a mutant that no test notices ("survived") points at a missing or weak assertion.
 *
 * Stryker has no Playwright runner, so the command runner runs the whole unit suite for each mutant
 * (about 1 s: no server, see tests/unit/playwright.config.ts).
 *
 * @type {import('@stryker-mutator/api/core').PartialStrykerOptions}
 */
export default {
  testRunner: 'command',
  // -x: stop at the first failing test (one is enough to kill the mutant).
  // One Playwright worker per mutant, 4 mutants at a time: more would overload the machine and turn
  // failing runs into false "timeouts" (Stryker counts a timeout as killed, which would hide weak tests).
  commandRunner: { command: 'npx playwright test --config=tests/unit/playwright.config.ts --workers=1 -x' },
  concurrency: 4,
  mutate: ['services/{payments-api,ledger-worker}/src/{domain,application}/**/*.ts'],
  // mutants that do not compile are discarded before running the tests
  checkers: ['typescript'],
  tsconfigFile: 'tsconfig.json',
  reporters: ['clear-text', 'html', 'json', 'progress'],
  htmlReporter: { fileName: 'reports/mutation/index.html' },
  jsonReporter: { fileName: 'reports/mutation/mutation.json' },
  thresholds: { high: 90, low: 80, break: 80 },
  ignorePatterns: ['reports', 'playwright-report', 'test-results', 'pacts', 'tests/karate/target'],
  tempDirName: '.stryker-tmp',
  cleanTempDir: 'always',
};
