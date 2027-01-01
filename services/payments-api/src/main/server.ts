import { buildApp } from './app.js';
import { loadConfig } from './config.js';
import { noBrokerWarning } from './event-bus.js';

const cfg = loadConfig();
const app = buildApp(cfg);

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => void app.close().then(() => process.exit(0)));
}

app
  .listen({ port: cfg.port, host: cfg.host })
  .then(() => {
    const warning = noBrokerWarning(cfg);
    if (warning) app.log.warn(warning);
    app.log.info(
      `payments-api on :${cfg.port} (provider: ${cfg.provider.mode}, events: ${cfg.kafka ? 'kafka' : 'memory'}, storage: ${cfg.database ? 'postgres' : 'memory'})`,
    );
  })
  .catch(err => {
    app.log.error(err);
    process.exit(1);
  });
