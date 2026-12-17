import { resetWireMock } from './wiremock';

// Mock mode: start every run from a clean WireMock (default route = pass through to Prism).
export default async function globalSetup() {
  if (process.env.TARGET_URL) return; // a deployed environment: no WireMock to reset
  if ((process.env.PROVIDER_MODE ?? 'mock') === 'mock') await resetWireMock();
}
