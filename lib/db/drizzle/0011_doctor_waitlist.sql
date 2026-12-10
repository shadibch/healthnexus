-- Doctor waitlist (reserve) table.
-- Receptionist can place up to 2 patients per doctor per day in reserve
-- when no open slots are available.  Position is 1 or 2.

CREATE TABLE IF NOT EXISTS "doctor_waitlist" (
  "id"         serial PRIMARY KEY,
  "doctor_id"  integer NOT NULL,
  "patient_id" integer NOT NULL,
  "date"       text NOT NULL,          -- YYYY-MM-DD
  "position"   integer NOT NULL,       -- 1 or 2
  "status"     text NOT NULL DEFAULT 'waiting', -- waiting | confirmed | cancelled
  "notes"      text,
  "created_at" timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS "doctor_waitlist_doctor_date_idx"
  ON "doctor_waitlist" ("doctor_id", "date");
