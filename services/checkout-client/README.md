# checkout-client

Small TypeScript client a checkout front-end would use to call `payments-api`. It is the **Pact consumer**: `tests/contract/consumer` records what it sends and relies on; `payments-api` verifies it (`tests/contract/provider`).

The session is a cookie that no script can read: the client never sees it, and its contract only names it in the provider
states (`usr_0123456789ab is signed in`, `an admin is signed in`, `nobody is signed in`).

The operations that `payments-api` does not serve yet (accounts, session, lists, refunds, dashboard) are recorded in
`pacts/planned`, which nobody verifies. When they are served: `DIR` = `pacts` in `spaces.pact.spec.ts`.
