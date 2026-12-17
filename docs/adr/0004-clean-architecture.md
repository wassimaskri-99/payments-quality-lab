# ADR 0004 — Clean Architecture with enforced dependency rules

Status: accepted (2026-12-17)

**Context.** The first layering (http / users / providers) worked but use cases still knew HTTP statuses, and the Mangopay wire format leaked into the core. A QA portfolio is read by engineers: the structure itself must show testability.

**Decision.** Four rings + `main/` in both services: domain (entities, branded value objects), application (use cases, ports, DTOs, errors without HTTP), infrastructure (adapters), interface (HTTP). Time and ids are ports (`Clock`, `IdGenerator`) so use cases are deterministic in tests. Each boundary has its own data type and one mapper. dependency-cruiser fails the build when a rule is broken.

**Consequences.** Use cases are unit-tested with hand-written fakes, no server. More files, each with one job. One documented exception: HTTP test hooks read the recording publisher (test-only routes).
