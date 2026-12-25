import { ApplicationError } from '../../application/application-error.js';
import type { PageQuery } from '../../application/dto/page.dto.js';

/** `limit` and `cursor` of a list, as they arrive: in text, their format already checked by the contract. */
export interface PageParams {
  readonly limit?: string;
  readonly cursor?: string;
}

export const numberOf = (text: string | undefined): number | undefined =>
  text === undefined ? undefined : Number(text);

export const pageQueryOf = ({ limit, cursor }: PageParams): PageQuery => ({ limit: numberOf(limit), cursor });

/** The contract accepts the 60th second of a leap minute, a Date does not. */
export function dateOf(name: string, text: string | undefined): Date | undefined {
  if (text === undefined) return undefined;
  const date = new Date(text);
  if (Number.isNaN(date.getTime())) throw new ApplicationError('VALIDATION_ERROR', `${name} is not a date we can use`);
  return date;
}
