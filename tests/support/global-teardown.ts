import { LANE } from './ports';

// Stops the PostgreSQL container before Playwright stops the servers (Ryuk remains the safety net).
export default async function globalTeardown() {
  if (process.env.PERSISTENCE === 'postgres' && !process.env.TARGET_URL) {
    await fetch(`http://127.0.0.1:${LANE.postgresControl}/stop`, { method: 'POST' });
  }
}
