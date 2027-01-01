# ADR 0016 — A limit of requests for each caller, and the same security headers on every answer

Status: accepted (2027-01-01, PQL-53). Completes [ADR 0014](0014-accounts-sessions-authorisation.md), which left the limit per IP to a
proxy that does not exist yet.

**Context.** Three things cost more than they cost the caller: a creation at Mangopay, a password to hash (164 ms, two at a time), a read at
Mangopay for each notification, which anybody can send. The limit per e-mail of ADR 0014 stops who attacks one account, not who
tries many, nor who fills the queue of scrypt. No answer carried a security header, except `Cache-Control`.

**Decision: limits.**

| Limit | Routes | Who is counted | Default, a minute |
| --- | --- | --- | --- |
| `creations` | `POST /users`, `POST /payins`, `POST /admin/payins/{id}/refunds` | the person; `/users` has no session: the address | 30 |
| `passwords` | `POST /session`, `POST /accounts`, `PUT /account/password` | the address; the person for the change of a password | 20 |
| `webhook` | `GET /hooks/mangopay` | the address | 600 |

- **Refusal.** `429 TOO_MANY_ATTEMPTS` with `Retry-After`, the code that the front already shows with the time to wait. Decided before the body
  is read and before the key is looked at: nothing was done, the same request with the same key can be sent again. A replay is
  counted too. `401` and `403` come first and are not counted. `/health`, `/ready` and the reads are never limited.
- **How it counts.** The whole allowance at once if the caller wants, then given back one call at a time (20 a minute = one every 3 s), not all together
  at the end of a minute. A refused call costs nothing. So the wait is short, and a caller above its limit is refused now
  and then, never for a long time: this matters for the webhook.
- **In memory, in each instance.** With *n* instances the limit is *n* times higher, and a restart forgets it. Enough to stop one caller
  from taking everything; exact counts would need one write in the database for each call, also during an attack. The limit per
  e-mail stays in the database, exact for all the instances.
- **Bounded.** 10,000 callers for each limit, about 2 MB in all. Who has its allowance back is forgotten; if there is still no room, the one silent for the
  longest is. An attacker with more than 10,000 addresses makes the count of others start again: it is above any limit per address anyway.
- **Address.** The one of the connection. `X-Forwarded-For` is ignored, because anybody can write it, unless the connection comes from
  `TRUSTED_PROXIES` (addresses or networks; `/0` is refused). Then the first address from the right that is not one of these proxies is
  counted: what the caller wrote before it changes nothing. IPv6 is counted by network `/64`, what one customer gets.
  **Each** proxy of the chain must be listed: behind a CDN and a private load balancer, the addresses of both. One forgotten, and all the
  callers behind it share one allowance.
- **Never off.** 1 to 1,000,000. The suites send everything from one address: their servers, and the environments `test` and `preprod` that
  run them, are set to 100,000.

**The webhook loses nothing.** Refused, a notification is not accepted, like any answer other than `200`. Mangopay sends it again every 10
minutes for an hour, then every 8 hours for 3 days, and disables the hook after 100 failures in a row. So:

- Mangopay and an attacker have two addresses, so two allowances: a flood takes nothing from Mangopay. This is only true if the API sees the real
  addresses: behind a proxy, `TRUSTED_PROXIES` is required.
- 600 at once, then 10 a second. Above it for a long time, one call is refused between others that pass: with ten times too many
  calls, 9 refusals in a row at most (a test counts them), far from 100. Reaching 100 takes more than 1,000 notifications a second.
- Even with the hook disabled, the result of a pay-in or of a refund of ours is read by the reconciliation ([ADR
  0013](0013-payin-reconciliation.md)), 20 minutes later for a pay-in, 5 for a refund. What only a notification tells would wait for a person: a refund
  made in Mangopay itself, and a pay-in that we do not know.
- Each refusal writes `too many requests, refused` with `limit: webhook` and adds 1 to `rate_limited_total` ([ADR 0018](0018-metrics-and-slo.md)).
  Raise `RATE_LIMIT_WEBHOOK_PER_MINUTE` if they come from Mangopay. The address is never in our logs, so it is the announced resource that tells:
  the line `incoming request` with the same `requestId` has it in `resource`. The id of a pay-in or a refund of ours: Mangopay, because a stranger
  cannot guess it. An id that we do not know: somebody else. The commands are in [WebhookFailing](../runbooks/WebhookFailing.md). The access log of the
  proxy, once there is one, has the addresses.

**Decision: headers.** On every answer, errors, `404` and unreadable requests included:

| Header | Value | Why |
| --- | --- | --- |
| `Content-Security-Policy` | `default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'` | an answer opened as a page runs nothing and is in no frame; `X-Frame-Options` would repeat it for browsers that no longer exist |
| `X-Content-Type-Options` | `nosniff` | JSON is never read as something else |
| `Referrer-Policy` | `no-referrer` | our addresses hold ids |
| `Cache-Control` | `no-store` | already there (ADR 0014): on everything, so nothing can be forgotten |
| `Strict-Transport-Security` | `max-age=31536000` | only with `BEHIND_HTTPS=1`; without `includeSubDomains`, the other hosts are not ours |

`BEHIND_HTTPS` is a setting of its own: `SESSION_COOKIE_SECURE=1` is the default also where nothing serves HTTPS. It refuses to start
without `TRUSTED_PROXIES`, because Node serves no HTTPS here: there is a proxy.

**Front-end.** Today only the development server serves it, so its policy is in `index.html`: our own scripts and styles, calls to our own origin, no
form sent by the browser itself. Every browser test fails if a page breaks it. The production build no longer writes the first styles into
the page (`inlineCritical: false`): it needs an inline script that the policy refuses. A `<meta>` cannot say `frame-ancestors`, nor the
other headers: whatever serves the front in production must send them.

**Alternatives rejected.** *`@fastify/rate-limit`, `@fastify/helmet`*: two dependencies for about a hundred lines; the first one counts by fixed
window, with long refusals in a row. *Redis*: one more service. *Only at the proxy*: it does not know the person, and there is none yet. It
**stays useful** with this: it is the only place that stops a flood before Node, counts for all the instances, and protects the reads. *Answer `200` to a
notification above the limit and read later*: a promise that nothing keeps. *Another code than `TOO_MANY_ATTEMPTS`*: an old client would not know it.

**Consequences.** People behind one address (a company, a mobile operator) share 20 sign-ins a minute: raise it if they get `429`. Started
with `docker compose`, a local API sees all the calls of this machine from one address. An attack from many addresses at once still fills the queue
of scrypt: 2 hashes of 164 ms at a time are 730 a minute, so about 37 addresses are enough instead of one. Requests without a session to a route that
needs one are not limited: each one that carries a cookie costs one read in the database.

Protected by: `tests/unit/payments-api/rate-limiter.spec.ts`, `rate-limits.spec.ts` (every operation of the contract called twice: those refused are
exactly those that declare `429`), `answer-headers.spec.ts`, `http-config.spec.ts`; `tests/front/content-security-policy.spec.ts`.
