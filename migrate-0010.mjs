/**
 * One-time migration: add google_calendar_id to doctors and
 * google_calendar_event_id to appointments in every tenant schema.
 *
 * Usage:
 *   node migrate-0010.mjs "postgres://user:pass@host:5432/db?sslmode=require"
 */

import pg from "pg";

const connectionString = process.argv[2];
if (!connectionString) {
  console.error("Usage: node migrate-0010.mjs <DATABASE_URL>");
  process.exit(1);
}

const client = new pg.Client({ connectionString, ssl: { rejectUnauthorized: false } });
await client.connect();

// 1. Apply to public schema (template for new tenants)
console.log("Patching public schema…");
await client.query(`ALTER TABLE public.doctors ADD COLUMN IF NOT EXISTS google_calendar_id text`);
await client.query(`ALTER TABLE public.appointments ADD COLUMN IF NOT EXISTS google_calendar_event_id text`);
console.log("  ✓ public.doctors.google_calendar_id");
console.log("  ✓ public.appointments.google_calendar_event_id");

// 2. Find every tenant schema
const { rows: schemas } = await client.query(`
  SELECT schema_name
  FROM information_schema.schemata
  WHERE schema_name LIKE 'tenant_clinic_id_%'
  ORDER BY schema_name
`);

if (schemas.length === 0) {
  console.log("No tenant schemas found.");
} else {
  for (const { schema_name } of schemas) {
    console.log(`Patching ${schema_name}…`);
    await client.query(`ALTER TABLE ${schema_name}.doctors ADD COLUMN IF NOT EXISTS google_calendar_id text`);
    await client.query(`ALTER TABLE ${schema_name}.appointments ADD COLUMN IF NOT EXISTS google_calendar_event_id text`);
    console.log(`  ✓ done`);
  }
}

await client.end();
console.log("\nMigration 0010 complete.");
