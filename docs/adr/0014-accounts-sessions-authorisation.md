# ADR 0014 — Accounts in our API, opaque session cookie, access refused by default

Status: accepted (2026-12-25). Decided by the owner: login in our own API, roles `admin` and `user`, session by cookie, no new
dependency or image, a session required by `GET /users/{id}`, `POST /payins` and `GET /payins/{id}`.

**Context.** Whoever knows an id can read a person or a payment. The front-end gets a user space and an admin space that shows
the personal data of everybody. No e-mail is sent by this project, so an address is never verified.

**Decision.**

- **Account.** `accounts`: id, e-mail in lower case (unique), password hash, role, `payer_id` (required and unique for a
  `user`, absent for an `admin`). `POST /accounts` = the registration of today + a password: payer at Mangopay, then payer and
  account in one transaction. `POST /users` does not change and becomes `deprecated`: it creates a payer nobody can sign in as.
  An existing payer is **never** attached to a new account by its e-mail: the address proves nothing.
- **Password.** 12 to 128 characters after NFKC, no composition rule. `crypto.scrypt` (asynchronous), N=16384 r=8 p=5, salt of
  16 bytes, 32 bytes: 16 MiB, 164 ms on the lab machine. Stored as `scrypt:N:r:p:salt:hash` (base64url, no `$`: compose would
  expand it). Compared with `timingSafeEqual`. Two hashes at a time per instance, 20 waiting, then `429`: the four threads
  of Node also serve DNS and files. The password is not in the idempotency fingerprint (a SHA-256 of it would be a weak hash
  in the database); a replay with another password is refused with `422 IDEMPOTENCY_KEY_REUSED`.
- **Another password** (added with PQL-50). `PUT /account/password` asks the current one: a session left open on a shared computer is
  not enough, and a wrong one counts in the limit of the sign-in. In one transaction the hash is replaced, only if it still is the
  one compared, and every other session of the account is deleted: whoever knew the old password is out. This session stays. An
  admin gets `403`: its hash comes from the environment. No key: after a lost answer, the new password is the current one, or not.
- **No oracle at login.** Unknown e-mail, wrong password, disabled admin: the same `401 INVALID_CREDENTIALS`, after a real scrypt
  on a fixed hash. At sign-up `409 EMAIL_ALREADY_USED` does tell that an account exists: without a verification e-mail,
  hiding it would only leave the person without an explanation.
- **Session.** 32 random bytes in base64url; only their SHA-256 is stored (`sessions`: hash, account, expiry). Cookie
  `session`: `HttpOnly; Path=/; SameSite=Lax`, `Secure` unless `SESSION_COOKIE_SECURE=0` (local only). `Lax`: the way back from
  Mangopay is a navigation from another site. Fixed life `SESSION_TTL_MINUTES` (480), never prolonged. A login always creates a new
  token. Logout deletes the row. Expired rows are purged with the keys. All answers carry `Cache-Control: no-store`.
- **CSRF.** No `GET` changes anything, except the webhook, which ignores sessions. A `POST`, `PUT` or `DELETE` whose `Sec-Fetch-Site` is present and neither `same-origin`
  nor `none` gets `403`, login included. With `SameSite=Lax`, JSON bodies only and no CORS, no token is needed.
- **Brute force.** `login_attempts`, one row per SHA-256 of the e-mail, known or not: 10 attempts per 15 minutes, then `429` +
  `Retry-After`, even with the right password. The replay of `POST /accounts` compares a password too: same count. Counted in
  one atomic statement when the call has its turn, just **before** the hash, so it holds for simultaneous calls and several
  instances. A call refused because 20 are waiting is not counted and writes no row: an overload locks nobody, and the table
  grows at the pace of scrypt only. Deleted by a success; the rows that are over are purged with the keys.
- **Admins come from the environment only**: `ADMIN_ACCOUNTS=email=hash,email=hash`, hashes made by `npm run password:hash` (reads
  stdin). At start-up the listed admins are created or updated; an admin no longer listed is disabled; a disabled admin or
  a changed hash loses its sessions. Empty = no admin and a warning, never a default one. An address that already is a user
  account stays a user, with an error in the log. Works in memory and in PostgreSQL, and is the way to recover a lost password.
- **Authorisation.** One hook reads the session; each route declares `access: public | session | admin`, and a route that does not is an
  error at start-up. No session: `401 UNAUTHENTICATED`. Wrong role on `/admin/*`: `403 FORBIDDEN`. The use cases receive the
  actor and decide ownership: what belongs to somebody else answers exactly like what does not exist (`404 NOT_FOUND`, and
  `422 PAYER_NOT_FOUND` for `POST /payins`), checked **before** the idempotency key. An admin can read everything and cannot pay.
- **Sessions for the tests.** `POST /__test/sessions` opens one without a password, an admin's too. It needs `TEST_HOOKS=1` **and**
  `TEST_SESSIONS=1`; no file of `config/env/` sets the second one, `test` included, and a test checks it.
- **Logs.** `accountId` in each request line. Never the e-mail, the cookie, the token or its hash.

**Alternatives rejected.** *JWT*: cannot be revoked without a table, which is a session. *Sign-up inside `POST /users`*: a
required password is one more breaking change. *Token in `localStorage`*: readable by any script. *`SameSite=Strict`*: safer on
paper, but depends on how browsers treat the reload after a payment. *First account = admin*: whoever comes first.
*Limit per IP*: every caller has the address of the proxy; to put in the proxy when there is one. **Changed by [ADR
0016](0016-rate-limits-and-headers.md)**: there is one now, and the proxies to trust are a setting.

**Consequences.** One read more in the database per request. With `memory`, a restart signs everybody out and loses the accounts,
as it already loses the payers. Known limits: anybody can keep an address blocked by failing 10 times every 15 minutes;
one try on each of many addresses is slowed down by scrypt only; about 12 anonymous calls per second (two hashes of 164 ms at a
time) keep the queue full, and then most people get `429` at the sign-in and the sign-up, admins included: one address can no longer do it alone
([ADR 0016](0016-rate-limits-and-headers.md)), many together still can;
whoever signs up first with the address of a future admin keeps it as a user; no reset of a lost password and no verification of the e-mail of a user; no
second factor for admins. Passwords need HTTPS: none is configured here, so no real person before that.

Protected by: a test that starts the API with a route without `access`; one table of every route × (nobody, owner, other user,
admin); suites shared by memory and PostgreSQL for accounts, sessions and attempts; a browser test of the way back from
another site (`localhost` and `127.0.0.1` are two sites).

**Decided by the owner (2026-12-25).** No data of a real person, and no password used elsewhere, on any environment reached
without HTTPS. Today the deployed stacks only live on the GitHub runner, reached by `127.0.0.1`: the first one with an address
needs HTTPS first, with `SESSION_COOKIE_SECURE=1`. `ADMIN_ACCOUNTS` comes from a secret of each GitHub environment.
