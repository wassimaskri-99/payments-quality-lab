/**
 * `at`, or `start` when it is later: what happened to something cannot be older than itself. The clocks of two instances differ a
 * little, and one may read the end of what the other has just started.
 */
export const notBefore = (start: Date, at: Date): Date => (at < start ? start : at);
