import { readFileSync } from 'node:fs';
import { DEFAULT_SCHEMA, load, Type } from 'js-yaml';

export interface Resource {
  readonly Type: string;
  readonly DeletionPolicy?: string;
  readonly DependsOn?: string | readonly string[];
  readonly Properties: Readonly<Record<string, unknown>>;
}
export interface Template {
  readonly Parameters: Readonly<Record<string, { readonly Default?: unknown }>>;
  readonly Resources: Readonly<Record<string, Resource>>;
  readonly Outputs?: Readonly<Record<string, unknown>>;
}

const TAGS = ['Ref', 'Sub', 'GetAtt', 'GetAZs', 'Select', 'Equals', 'Not', 'FindInMap', 'Base64', 'Join', 'If'];
const KINDS = ['scalar', 'sequence', 'mapping'] as const;
/** `!Ref Vpc` is read as `{ Ref: 'Vpc' }`, the JSON form of CloudFormation. */
const schema = DEFAULT_SCHEMA.extend(
  TAGS.flatMap(tag =>
    KINDS.map(kind => new Type(`!${tag}`, { kind, construct: (value: unknown) => ({ [tag]: value }) })),
  ),
);

export const textOf = (name: string) => readFileSync(`infra/aws/${name}`, 'utf8');
export const templateOf = (name: string) => load(textOf(name), { schema }) as Template;

/** The resources of one type, by logical name. */
export const resources = (template: Template, type: string) =>
  Object.fromEntries(Object.entries(template.Resources).filter(([, resource]) => resource.Type === type));
