const SECONDS = /^\d+$/;
/** The only date format a server may send (RFC 9110). Stricter than Date.parse, which reads a date in "-1" or "1.5". */
const HTTP_DATE = /^[A-Z][a-z]{2}, \d{2} [A-Z][a-z]{2} \d{4} \d{2}:\d{2}:\d{2} GMT$/;

/** The wait a Retry-After header asks for, unbounded. Undefined: no header, unreadable, or nothing left to wait. */
export function retryAfterMs(header: string | null, now: Date): number | undefined {
  const value = header?.trim() ?? '';
  const ms = SECONDS.test(value) ? Number(value) * 1000 : untilHttpDate(value, now);
  return ms > 0 ? ms : undefined;
}

/** NaN when it is not a date. */
const untilHttpDate = (value: string, now: Date): number =>
  HTTP_DATE.test(value) ? Date.parse(value) - now.getTime() : NaN;
