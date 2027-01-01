function fn() {
  // Every URL comes from a system property (see pom.xml), so the same suite runs against a local API,
  // the docker compose stack, a parallel lane (PQL_PORT_OFFSET) or a deployed environment.
  var prop = function (name, fallback) {
    var value = karate.properties[name];
    // an unset Maven property arrives as the literal text "${name}"
    return value && value !== '' && value.indexOf('${') !== 0 ? value : fallback;
  };
  var config = {
    env: karate.env || 'local',
    baseUrl: prop('baseUrl', 'http://127.0.0.1:3000'),
    // WireMock sits between the API and the Mangopay mock: only needed by @resilience
    wiremockUrl: prop('wiremockUrl', ''),
    // Prism, the Mangopay mock behind WireMock: the default WireMock route goes back to it
    prismUrl: prop('prismUrl', 'http://127.0.0.1:4010'),
    // read-only view of the ledger-worker: only needed by @kafka
    ledgerUrl: prop('ledgerUrl', ''),
    // the mock of Mangopay that remembers its pay-ins and refunds: only needed by @remembering-mangopay
    mangopayUrl: prop('mangopayUrl', ''),
    // cuts PostgreSQL from the services (tests/support/database-switch.ts): only needed by @outage
    databaseSwitchUrl: prop('databaseSwitchUrl', ''),
    // how the API stores its data (memory or postgres); empty = unknown, the @kafka-down scenarios are not run
    persistence: prop('persistence', ''),
    // the OpenAPI contracts are the single source of the response schemas (nothing copied by hand)
    contractsDir: prop('contractsDir', '../../contracts'),
    // provider settings of the API under test in @resilience (same values as playwright.config.ts)
    providerMaxAttempts: parseInt(prop('providerMaxAttempts', '3')),
    providerTimeoutMs: parseInt(prop('providerTimeoutMs', '800'))
  };
  karate.configure('connectTimeout', 5000);
  karate.configure('readTimeout', 10000);
  // emails are personal data: masked in the logs and in the HTML reports kept as CI artifacts
  karate.configure('logModifier', Java.type('support.MaskingLogModifier').INSTANCE);
  karate.log('karate.env =', config.env, '| baseUrl =', config.baseUrl);
  return config;
}
