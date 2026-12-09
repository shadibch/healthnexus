-- Google Calendar integration: per-doctor calendar ID and event ID tracking
ALTER TABLE doctors ADD COLUMN IF NOT EXISTS google_calendar_id text;
ALTER TABLE appointments ADD COLUMN IF NOT EXISTS google_calendar_event_id text;
