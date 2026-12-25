import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import yaml from 'js-yaml';

// The HTTP contract is the single source of truth: request validation uses the schemas of
// contracts/payments-api.yaml, so the code cannot drift from what ajv, Pact, Postman and Karate check.
type JsonSchema = Record<string, unknown>;

interface OpenApiParameter {
  readonly name: string;
  readonly in: string;
  readonly required?: boolean;
  readonly schema: JsonSchema;
}

interface OpenApiDoc {
  readonly paths: Record<string, Record<string, { parameters?: OpenApiParameter[] }>>;
  readonly components: { schemas: Record<string, JsonSchema> };
}

const CONTRACT_PATH = resolve(__dirname, '../../../../../contracts/payments-api.yaml');
const doc = yaml.load(readFileSync(CONTRACT_PATH, 'utf8')) as OpenApiDoc;

export function bodySchema(name: string): JsonSchema {
  const schema = doc.components.schemas[name];
  if (!schema) throw new Error(`Schema ${name} is missing in ${CONTRACT_PATH}`);
  return withoutRefs(schema) as JsonSchema;
}

/** Fastify validates one schema at a time: the ones it refers to are written in its place. */
function withoutRefs(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(withoutRefs);
  if (typeof node !== 'object' || node === null) return node;
  const ref = (node as { $ref?: unknown }).$ref;
  if (typeof ref === 'string') return bodySchema(ref.slice(ref.lastIndexOf('/') + 1));
  return Object.fromEntries(Object.entries(node).map(([key, value]) => [key, withoutRefs(value)]));
}

/** JSON schema of an operation's query string, built from its OpenAPI parameters. */
export function querySchema(path: string, method: string): JsonSchema {
  const params = (doc.paths[path]?.[method]?.parameters ?? []).filter(p => p.in === 'query');
  if (params.length === 0) throw new Error(`No query parameters for ${method.toUpperCase()} ${path} in the contract`);
  return {
    type: 'object',
    required: params.filter(p => p.required).map(p => p.name),
    properties: Object.fromEntries(params.map(p => [p.name, p.schema])),
  };
}

/** The same for a list: an unknown parameter is refused, because a filter with a typing error would show too much in silence. */
export const listQuerySchema = (path: string): JsonSchema => ({
  ...querySchema(path, 'get'),
  additionalProperties: false,
});
