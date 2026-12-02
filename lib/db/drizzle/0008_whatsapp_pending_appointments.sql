CREATE TABLE IF NOT EXISTS public.whatsapp_pending_appointments (
  medical_center_id integer NOT NULL,
  phone text NOT NULL,
  doctor_id text NOT NULL,
  doctor_name text NOT NULL,
  date text NOT NULL,
  hour text NOT NULL,
  minute text NOT NULL,
  language text DEFAULT 'ar' NOT NULL,
  status text DEFAULT 'AWAITING_REGISTRATION' NOT NULL,
  created_at timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT whatsapp_pending_appointments_pk PRIMARY KEY (medical_center_id, phone)
);
