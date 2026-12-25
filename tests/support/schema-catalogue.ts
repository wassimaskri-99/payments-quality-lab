import { adminSettings, sql } from './database';

export interface Column {
  readonly table: string;
  readonly column: string;
  readonly type: string;
  readonly nullable: boolean;
}
export interface Rule {
  readonly table: string;
  readonly name: string;
  readonly definition: string;
}

/** Columns, constraints and indexes of schema app as PostgreSQL sees them (the migration tool's table excluded). */
export async function catalogueOf(database: string) {
  const db = adminSettings(database);
  const columns = await sql<Column>(
    db,
    `SELECT c.relname AS table, a.attname AS column, format_type(a.atttypid, a.atttypmod) AS type,
            NOT a.attnotnull AS nullable
     FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'app' AND c.relkind = 'r' AND c.relname <> 'pgmigrations' AND a.attnum > 0 AND NOT a.attisdropped
     ORDER BY c.relname, a.attnum`,
  );
  const constraints = await sql<Rule>(
    db,
    // contype n = NOT NULL, already in the columns
    `SELECT c.relname AS table, k.conname AS name, pg_get_constraintdef(k.oid) AS definition
     FROM pg_constraint k JOIN pg_class c ON c.oid = k.conrelid JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'app' AND c.relname <> 'pgmigrations' AND k.contype <> 'n' ORDER BY 1, 2`,
  );
  const indexes = await sql<Rule>(
    db,
    // indexes behind a PRIMARY KEY or UNIQUE constraint are already in the constraints
    `SELECT tablename AS table, indexname AS name, regexp_replace(indexdef, '^CREATE (UNIQUE )?.* USING ', '\\1') AS definition
     FROM pg_indexes WHERE schemaname = 'app' AND tablename <> 'pgmigrations'
       AND indexname NOT IN (SELECT conname FROM pg_constraint) ORDER BY 1, 2`,
  );
  const rights = await sql<{ table: string; rights: string }>(
    db,
    `SELECT table_name AS table, string_agg(privilege_type::text, ', ' ORDER BY privilege_type::text) AS rights
     FROM information_schema.role_table_grants WHERE table_schema = 'app' AND grantee IN ('payments_app', 'ledger_app')
     GROUP BY table_name ORDER BY table_name`,
  );
  const uncommented = await sql<{ name: string }>(
    db,
    `SELECT c.relname AS name FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'app' AND c.relname <> 'pgmigrations' AND obj_description(c.oid) IS NULL
       AND (c.relkind = 'r' OR (c.relkind = 'i' AND c.relname NOT IN (SELECT conname FROM pg_constraint)))`,
  );
  return { columns, constraints, indexes, rights, uncommented };
}

/** The CHECK constraints created again from their own text, as a restore does; the database is left as it was. */
export async function checksReadAgain(database: string, checks: readonly Rule[]): Promise<Rule[]> {
  const db = adminSettings(database);
  await sql(db, 'CREATE SCHEMA restored');
  try {
    for (const { table, name, definition } of checks) {
      await sql(db, `CREATE TABLE IF NOT EXISTS restored.${table} (LIKE app.${table})`);
      await sql(db, `ALTER TABLE restored.${table} ADD CONSTRAINT ${name} ${definition}`);
    }
    return await sql<Rule>(
      db,
      `SELECT c.relname AS table, k.conname AS name, pg_get_constraintdef(k.oid) AS definition
       FROM pg_constraint k JOIN pg_class c ON c.oid = k.conrelid
       WHERE k.connamespace = 'restored'::regnamespace AND k.contype = 'c' ORDER BY 1, 2`,
    );
  } finally {
    await sql(db, 'DROP SCHEMA restored CASCADE');
  }
}
