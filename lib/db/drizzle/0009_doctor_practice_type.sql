-- How the doctor practices. Null keeps existing doctors unclassified.
ALTER TABLE public.doctors ADD COLUMN IF NOT EXISTS practice_type text;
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
      'ALTER TABLE %I.doctors ADD COLUMN IF NOT EXISTS practice_type text',
      tenant_schema_name
    );
  END LOOP;
END $$;
