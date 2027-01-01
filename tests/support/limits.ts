/** Settings of an API under test: all the calls of a run come from one address, far more than one caller may send. */
export const HIGH_LIMITS = {
  RATE_LIMIT_CREATIONS_PER_MINUTE: '100000',
  RATE_LIMIT_PASSWORDS_PER_MINUTE: '100000',
  RATE_LIMIT_WEBHOOK_PER_MINUTE: '100000',
} as const;
