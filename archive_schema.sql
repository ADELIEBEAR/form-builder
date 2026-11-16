-- Reversible form storage. Existing forms and all responses are preserved.
ALTER TABLE public.forms ADD COLUMN IF NOT EXISTS archived_at timestamptz;
