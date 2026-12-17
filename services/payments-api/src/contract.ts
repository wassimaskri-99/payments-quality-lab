import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import yaml from 'js-yaml';

// Single source of truth: request validation uses the schemas of contracts/payments-api.yaml,
// so the code cannot drift from the contract the tests (ajv, Pact, Postman, Karate) check.
type JsonSchema = Record<string, unknown>;

interface OpenApiParameter {
  name: string;
  in: string;
  required?: boolean;
  schema: JsonSchema;
}

interface OpenApiDoc {
  paths: Record<string, Record<string, { parameters?: OpenApiParameter[] }>>;
  components: { schemas: Record<string, JsonSchema> };
}

const CONTRACT_PATH = resolve(__dirname, '../../../contracts/payments-api.yaml');
const doc = yaml.load(readFileSync(CONTRACT_PATH, 'utf8')) as OpenApiDoc;

export function componentSchema(name: string): JsonSchema {
  const schema = doc.components.schemas[name];
  if (!schema) throw new Error(`Schema ${name} is missing in ${CONTRACT_PATH}`);
  return schema;
}

/** Builds a JSON schema for the query string of an operation from its OpenAPI parameters. */
export function querySchema(path: string, method: string): JsonSchema {
  const params = (doc.paths[path]?.[method]?.parameters ?? []).filter(p => p.in === 'query');
  if (params.length === 0) throw new Error(`No query parameters for ${method.toUpperCase()} ${path} in the contract`);
  return {
    type: 'object',
    required: params.filter(p => p.required).map(p => p.name),
    properties: Object.fromEntries(params.map(p => [p.name, p.schema])),
  };
}
