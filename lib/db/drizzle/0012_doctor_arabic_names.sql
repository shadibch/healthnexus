-- Add optional Arabic name columns to the doctors table.
ALTER TABLE "doctors"
  ADD COLUMN IF NOT EXISTS "first_name_ar" text,
  ADD COLUMN IF NOT EXISTS "last_name_ar"  text;
--> statement-breakpoint

DO $$
DECLARE
  tenant_schema_name text;
BEGIN
  FOR tenant_schema_name IN
    SELECT schema_name FROM information_schema.schemata
    WHERE schema_name ~ '^tenant_clinic_id_[0-9]+$'
  LOOP
    EXECUTE format(
      'ALTER TABLE %I.doctors ADD COLUMN IF NOT EXISTS first_name_ar text, ADD COLUMN IF NOT EXISTS last_name_ar text',
      tenant_schema_name
    );
  END LOOP;
END $$;
