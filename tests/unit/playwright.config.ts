import { defineConfig } from '@playwright/test';

// Unit tests only: no server, no WireMock, no global setup. Fast enough to be run once per mutant by Stryker.
export default defineConfig({
  testDir: '.',
  reporter: 'dot',
});
