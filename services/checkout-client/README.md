# checkout-client

Small TypeScript client a checkout front-end would use to call `payments-api`. It is the **Pact consumer**: `tests/contract/consumer` records what it sends and relies on; `payments-api` verifies it (`tests/contract/provider`).
