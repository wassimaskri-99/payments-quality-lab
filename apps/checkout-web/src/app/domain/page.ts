/** One page of a list, the newest first. `next`: how to ask for the following one, absent at the end. */
export interface Page<T> {
  readonly items: readonly T[];
  readonly next?: string | undefined;
}
