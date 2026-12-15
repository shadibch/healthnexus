/**
 * Idempotent schema migrations for existing tenant schemas.
 *
 * The startup script uses `drizzle-kit push` which syncs the public schema
 * only. Tenant schemas are created via `CREATE TABLE ... LIKE public.<t>` at
 * clinic-creation time, so they never receive columns added after they were
 * created. This module patches them on every boot using ALTER TABLE ... ADD
 * COLUMN IF NOT EXISTS, which is a no-op when the column already exists.
 */
import { pool } from "@workspace/db";
import { logger } from "./logger";

interface ColumnPatch {
  table: string;
  column: string;
  type: string;
}

const PATCHES: ColumnPatch[] = [
  { table: "doctors", column: "google_calendar_id", type: "text" },
  { table: "doctors", column: "first_name_ar", type: "text" },
  { table: "doctors", column: "last_name_ar", type: "text" },
  { table: "appointments", column: "google_calendar_event_id", type: "text" },
];

export async function runTenantMigrations(): Promise<void> {
  const client = await pool.connect();
  try {
    const { rows } = await client.query<{ schema_name: string }>(
      `SELECT schema_name FROM information_schema.schemata
       WHERE schema_name ~ '^tenant_clinic_id_[0-9]+$'
       ORDER BY schema_name`,
    );

    if (rows.length === 0) return;

    for (const { schema_name } of rows) {
      for (const { table, column, type } of PATCHES) {
        await client.query(
          `ALTER TABLE ${schema_name}.${table} ADD COLUMN IF NOT EXISTS ${column} ${type}`,
        );
      }
    }

    logger.info({ schemas: rows.length, patches: PATCHES.length }, "tenant schema migrations complete");
  } catch (err) {
    logger.error({ err }, "tenant schema migrations failed");
    throw err;
  } finally {
    client.release();
  }
}
