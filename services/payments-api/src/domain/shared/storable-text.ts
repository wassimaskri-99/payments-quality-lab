/** PostgreSQL stores neither U+0000 nor half of a surrogate pair: refuse them before any side effect. */
export const isStorable = (raw: string): boolean => !raw.includes('\0') && !/\p{Surrogate}/u.test(raw);
