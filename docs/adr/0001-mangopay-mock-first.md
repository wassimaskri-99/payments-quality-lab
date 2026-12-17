# ADR 0001 — Mangopay: mock first, sandbox optional

Status: accepted (2026-12-17)

**Context.** Mangopay sandbox keys come from the Dashboard (access through Sales) and every call must come from an allow-listed IP. CI runners have no fixed IP.

**Decision.** Two provider modes behind the same `MangopayClient`: `mock` (default, CI) = Prism serving `contracts/mangopay-subset.yaml`, with WireMock in front for fault injection; `sandbox` = the real API, keys only in `.env`.

**Consequences.** The whole suite runs anywhere with no secret. The subset spec must be kept close to the real API; sandbox runs are manual. Load tests never hit the sandbox.
