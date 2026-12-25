/** Where an item stands in a list, by its date of creation; the id decides between two of the same moment. */
export interface Position {
  readonly createdAt: Date;
  readonly id: string;
}

/** A part of a list, the newest first. */
export interface PageRequest {
  /** Only the items that come after this one, so older; undefined = from the newest. */
  readonly after: Position | undefined;
  readonly limit: number;
}
