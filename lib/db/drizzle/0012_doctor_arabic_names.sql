-- Add optional Arabic name columns to the doctors table.
ALTER TABLE "doctors"
  ADD COLUMN IF NOT EXISTS "first_name_ar" text,
  ADD COLUMN IF NOT EXISTS "last_name_ar"  text;
