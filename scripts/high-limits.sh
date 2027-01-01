# Sourced by the scripts that test an API: all their calls come from one address, far more than one caller may send
# (docs/adr/0016-rate-limits-and-headers.md).
export RATE_LIMIT_CREATIONS_PER_MINUTE=100000 RATE_LIMIT_PASSWORDS_PER_MINUTE=100000 RATE_LIMIT_WEBHOOK_PER_MINUTE=100000
