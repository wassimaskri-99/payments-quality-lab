import { ApplicationError } from '../application-error.js';
import type { Page, PageQuery } from '../dto/page.dto.js';
import type { PageRequest, Position } from '../ports/page-request.js';

const DEFAULT_LIMIT = 20;
/** Milliseconds, then the id: `1766649600000.pay_0123456789ab`, in base64url. */
const POSITION = /^(\d{1,13})\.((?:pay|usr)_[a-z0-9]{12})$/;

const encodeCursor = ({ createdAt, id }: Position): string =>
  Buffer.from(`${createdAt.getTime()}.${id}`).toString('base64url');

/** A cursor that was cut or changed is refused: read as another place, it would hide items in silence. */
function decodeCursor(cursor: string, idPrefix: IdPrefix): Position {
  const [, ms = '', id = ''] = POSITION.exec(Buffer.from(cursor, 'base64url').toString()) ?? [];
  const position = { createdAt: new Date(Number(ms)), id };
  if (!id.startsWith(idPrefix) || encodeCursor(position) !== cursor) {
    throw new ApplicationError('VALIDATION_ERROR', 'cursor is not the nextCursor of a page of this list');
  }
  return position;
}

type IdPrefix = 'pay_' | 'usr_';

/**
 * One page of a list. The next one starts after the last item of this one, not at a number of items: what is created meanwhile
 * moves nothing. `find` is asked for one more item than the page, to know whether there are others.
 */
export async function readPage<T extends Position>(
  { limit = DEFAULT_LIMIT, cursor }: PageQuery,
  idPrefix: IdPrefix,
  find: (request: PageRequest) => Promise<readonly T[]>,
): Promise<Page<T>> {
  const after = cursor === undefined ? undefined : decodeCursor(cursor, idPrefix);
  const found = await find({ after, limit: limit + 1 });
  const items = found.slice(0, limit);
  const last = found.length > limit ? items.at(-1) : undefined;
  return { items, ...(last ? { nextCursor: encodeCursor(last) } : {}) };
}
