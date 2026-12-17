// Gate `npm run lint:contracts`: the contracts in contracts/ are valid and follow docs/quality/definition-of-done.md.
//  - every OpenAPI file is valid OpenAPI 3.0 (structure + $refs)
//  - payments-api: request bodies refuse unknown fields, every response carries X-Request-Id,
//    every 4xx/5xx body is the Error schema
//  - every example (schemas and named response examples) matches its own schema
//  - the Kafka event JSON Schema compiles
// Exit code 1 and one line per problem when something is wrong.
import SwaggerParser from '@apidevtools/swagger-parser';
import Ajv from 'ajv';
import addFormats from 'ajv-formats';
import { readFileSync } from 'node:fs';

const OPENAPI_FILES = ['contracts/payments-api.yaml', 'contracts/mangopay-subset.yaml', 'contracts/ledger-view.yaml'];
const EVENT_SCHEMA = 'contracts/events/payment-event.schema.json';
const PUBLIC_API = 'contracts/payments-api.yaml';
const METHODS = ['get', 'post', 'put', 'patch', 'delete'];

const newAjv = () => {
  // strict off: OpenAPI keywords (example, nullable, x-*) are not JSON Schema keywords
  const ajv = new Ajv({ strict: false, allErrors: true });
  addFormats(ajv);
  return ajv;
};

/** [path, method, operation] for every operation of a dereferenced document. */
const operationsOf = doc =>
  Object.entries(doc.paths).flatMap(([path, item]) => METHODS.filter(m => item[m]).map(m => [path, m, item[m]]));

/** Object schemas (the schema itself and every nested property / item) that accept unknown fields. */
function openObjects(schema, where) {
  if (!schema || typeof schema !== 'object') return [];
  const nested = [
    ...Object.entries(schema.properties ?? {}).flatMap(([k, s]) => openObjects(s, `${where}.${k}`)),
    ...openObjects(schema.items, `${where}[]`),
  ];
  const isOpenObject = schema.type === 'object' && schema.additionalProperties !== false;
  return isOpenObject ? [where, ...nested] : nested;
}

/** Rules of one response of the public API: correlation header, and the Error schema for every 4xx/5xx. */
function responseRules(id, status, res, errorSchema) {
  const problems = [];
  if (!res.headers?.['X-Request-Id']) problems.push(`${id} ${status}: missing X-Request-Id header`);
  const schema = res.content?.['application/json']?.schema;
  if (Number(status) >= 400 && schema !== errorSchema)
    problems.push(`${id} ${status}: error body must be the Error schema`);
  return problems;
}

function publicApiRules(doc) {
  return operationsOf(doc).flatMap(([path, method, op]) => {
    const id = `${method.toUpperCase()} ${path}`;
    const body = op.requestBody?.content?.['application/json']?.schema;
    return [
      ...openObjects(body, 'body').map(where => `${id}: ${where} must set additionalProperties: false`),
      ...Object.entries(op.responses).flatMap(([status, res]) =>
        responseRules(id, status, res, doc.components.schemas.Error),
      ),
    ];
  });
}

function schemaExamples(file, doc, ajv) {
  return Object.entries(doc.components?.schemas ?? {})
    .filter(([, schema]) => schema.example !== undefined)
    .filter(([, schema]) => !ajv.validate(schema, schema.example))
    .map(([name]) => `${file}: example of ${name} does not match it: ${ajv.errorsText()}`);
}

function responseExamples(file, doc, ajv) {
  const problems = [];
  for (const [path, method, op] of operationsOf(doc)) {
    for (const [status, res] of Object.entries(op.responses)) {
      const media = res.content?.['application/json'];
      const named = Object.entries(media?.examples ?? {}).map(([name, ex]) => [name, ex.value]);
      const all = media?.example === undefined ? named : [['example', media.example], ...named];
      for (const [name, value] of all) {
        if (!ajv.validate(media.schema, value)) {
          problems.push(`${file} ${method.toUpperCase()} ${path} ${status} example "${name}": ${ajv.errorsText()}`);
        }
      }
    }
  }
  return problems;
}

async function checkOpenApi(file) {
  try {
    await SwaggerParser.validate(file);
  } catch (e) {
    return { problems: [`${file}: invalid OpenAPI - ${e.message}`], planned: [] };
  }
  const doc = await SwaggerParser.dereference(file);
  const ajv = newAjv();
  const problems = [
    ...(file === PUBLIC_API ? publicApiRules(doc) : []),
    ...schemaExamples(file, doc, ajv),
    ...responseExamples(file, doc, ajv),
  ];
  const planned = operationsOf(doc)
    .filter(([, , op]) => op['x-planned-in'])
    .map(([path, method, op]) => `${file}: ${method.toUpperCase()} ${path} (${op['x-planned-in']})`);
  return { problems, planned };
}

function checkEventSchema() {
  try {
    newAjv().compile(JSON.parse(readFileSync(EVENT_SCHEMA, 'utf8')));
    return [];
  } catch (e) {
    return [`${EVENT_SCHEMA}: ${e.message}`];
  }
}

const results = await Promise.all(OPENAPI_FILES.map(checkOpenApi));
const problems = [...results.flatMap(r => r.problems), ...checkEventSchema()];
const planned = results.flatMap(r => r.planned);

for (const line of planned) console.log(`planned (contract only, not served yet): ${line}`);
if (problems.length > 0) {
  for (const line of problems) console.error(`✗ ${line}`);
  console.error(`\n${problems.length} contract problem(s)`);
  process.exit(1);
}
console.log(`✓ ${OPENAPI_FILES.length} OpenAPI contracts + 1 event schema are valid`);
