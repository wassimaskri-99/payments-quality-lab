export interface PageQuery {
  /** 1 to 100; undefined = 20. */
  readonly limit?: number | undefined;
  /** `nextCursor` of the previous page; undefined = the first page. */
  readonly cursor?: string | undefined;
}

export interface Page<T> {
  readonly items: readonly T[];
  /** Only when there are others. */
  readonly nextCursor?: string;
}
