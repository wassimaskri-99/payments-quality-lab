import type { PageRequest, Position } from '../../../application/ports/page-request.js';

/** Whether `item` was created after `other`; the id decides between two of the same moment. */
export const isAfter = (item: Position, other: Position): boolean =>
  item.createdAt > other.createdAt || (item.createdAt.getTime() === other.createdAt.getTime() && item.id > other.id);

/** The page of a list kept in memory, as `ORDER BY created_at DESC, id DESC` gives it. */
export const newestFirst = <T extends Position>(items: readonly T[], { after, limit }: PageRequest): readonly T[] =>
  items
    .filter(item => after === undefined || isAfter(after, item))
    .sort((a, b) => (isAfter(a, b) ? -1 : 1))
    .slice(0, limit);
