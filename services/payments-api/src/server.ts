import { buildApp } from './app.js';
import { loadProviderConfig } from './mangopay.js';

const cfg = loadProviderConfig();
const app = buildApp(cfg);
const port = Number(process.env.PORT ?? 3000);

for (const sig of ['SIGINT', 'SIGTERM'] as const) process.once(sig, () => void app.close().then(() => process.exit(0)));

app.listen({ port, host: process.env.HOST ?? '127.0.0.1' }).then(() => {
  app.log.info(`payments-api on :${port} (provider mode: ${cfg.mode}, base: ${cfg.baseUrl})`);
});
