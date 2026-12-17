/**
 * Email -> first letter + *** + @domain ("w***@example.com"): enough to recognise a case in the logs,
 * not enough to contact the person. Anything that is not an email-looking string becomes "***".
 */
export function maskEmail(value: unknown): string {
  if (typeof value !== 'string') return '***';
  const at = value.lastIndexOf('@');
  if (at < 0) return '***';
  return `${value.slice(0, Math.min(at, 1))}***${value.slice(at)}`;
}

/** pino `redact` options: every `email` field (top level, one or two levels deep) is masked in every log line. */
export const LOG_REDACTION = {
  paths: ['email', '*.email', '*.*.email'],
  censor: (value: unknown) => maskEmail(value),
};
