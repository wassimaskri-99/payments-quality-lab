# Architecture

Full architecture (diagram, 8 skills mapping, stack): see the Claude Doc "Payments Quality Lab — Architecture".

Flow: tests → payments-api → Mangopay (mock or sandbox). Mangopay webhooks → payments-api `/hooks/mangopay` → Kafka `payments.events` → ledger-worker.
