-- Private, insert-only routing. No existing forms or responses are rewritten.
CREATE SCHEMA IF NOT EXISTS form_builder_private;
REVOKE ALL ON SCHEMA form_builder_private FROM PUBLIC, anon, authenticated;

CREATE TABLE IF NOT EXISTS form_builder_private.response_routes (
  source_form_id uuid PRIMARY KEY REFERENCES public.forms(id) ON DELETE CASCADE,
  target_form_id uuid NOT NULL REFERENCES public.forms(id) ON DELETE CASCADE,
  every_n integer NOT NULL DEFAULT 3 CHECK (every_n >= 2),
  successful_submissions bigint NOT NULL DEFAULT 0 CHECK (successful_submissions >= 0),
  source_questions jsonb NOT NULL CHECK (jsonb_typeof(source_questions) = 'array'),
  target_questions jsonb NOT NULL CHECK (jsonb_typeof(target_questions) = 'array'),
  field_map jsonb NOT NULL CHECK (jsonb_typeof(field_map) = 'object'),
  enabled boolean NOT NULL DEFAULT false,
  activated_at timestamptz,
  CHECK (source_form_id <> target_form_id)
);
CREATE INDEX IF NOT EXISTS response_routes_target_idx
  ON form_builder_private.response_routes(target_form_id);
ALTER TABLE form_builder_private.response_routes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON form_builder_private.response_routes FROM PUBLIC, anon, authenticated;
DROP POLICY IF EXISTS response_routes_no_client_access ON form_builder_private.response_routes;
CREATE POLICY response_routes_no_client_access ON form_builder_private.response_routes
  FOR ALL TO anon, authenticated USING (false) WITH CHECK (false);

CREATE OR REPLACE FUNCTION form_builder_private.map_routed_answers(
  answers jsonb, field_map jsonb
) RETURNS jsonb
LANGUAGE plpgsql IMMUTABLE SET search_path = '' AS $$
DECLARE
  field record;
  mapped jsonb := '{}'::jsonb;
  target_key text;
BEGIN
  IF jsonb_typeof(answers) IS DISTINCT FROM 'object'
     OR jsonb_typeof(field_map) IS DISTINCT FROM 'object'
     OR field_map = '{}'::jsonb THEN
    RETURN NULL;
  END IF;
  FOR field IN SELECT * FROM jsonb_each(answers) LOOP
    IF jsonb_typeof(field.value) <> 'string'
       OR (NOT field_map ? field.key AND field.key NOT IN ('_ts', '_formTitle')) THEN
      RETURN NULL;
    END IF;
  END LOOP;
  FOR field IN SELECT * FROM jsonb_each(field_map) LOOP
    target_key := field.value #>> '{}';
    IF jsonb_typeof(field.value) <> 'string' OR target_key = ''
       OR field.key IN ('_ts', '_formTitle', '__proto__', 'constructor', 'prototype')
       OR target_key IN ('_ts', '_formTitle', '__proto__', 'constructor', 'prototype')
       OR mapped ? target_key OR NOT answers ? field.key
       OR btrim(answers ->> field.key) = '' THEN
      RETURN NULL;
    END IF;
    mapped := mapped || jsonb_build_object(target_key, answers -> field.key);
  END LOOP;
  IF answers ? '_ts' THEN
    mapped := mapped || jsonb_build_object('_ts', answers -> '_ts');
  END IF;
  -- Keep entered values verbatim; do not invent a destination form title.
  RETURN mapped;
END;
$$;
REVOKE ALL ON FUNCTION form_builder_private.map_routed_answers(jsonb, jsonb)
  FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION form_builder_private.route_new_response()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  route form_builder_private.response_routes%ROWTYPE;
  source_form record;
  target_form record;
  mapped jsonb;
  sequence_number bigint;
BEGIN
  SELECT * INTO route FROM form_builder_private.response_routes
  WHERE source_form_id = NEW.form_id AND enabled FOR UPDATE;
  IF NOT FOUND THEN RETURN NEW; END IF;

  SELECT user_id, is_published, archived_at, questions INTO source_form
  FROM public.forms WHERE id = route.source_form_id;
  SELECT user_id, is_published, archived_at, questions INTO target_form
  FROM public.forms WHERE id = route.target_form_id;
  IF source_form.user_id IS DISTINCT FROM target_form.user_id
     OR (auth.uid() IS NOT NULL AND auth.uid() IS DISTINCT FROM source_form.user_id)
     OR source_form.is_published IS DISTINCT FROM true
     OR target_form.is_published IS DISTINCT FROM true
     OR source_form.archived_at IS NOT NULL OR target_form.archived_at IS NOT NULL
     OR source_form.questions IS DISTINCT FROM route.source_questions
     OR target_form.questions IS DISTINCT FROM route.target_questions THEN
    RETURN NEW;
  END IF;

  mapped := form_builder_private.map_routed_answers(NEW.answers, route.field_map);
  IF mapped IS NULL THEN RETURN NEW; END IF;

  -- The row lock serializes concurrent submissions. An INSERT error rolls back
  -- this increment too, including a rejection by the existing token-gated RLS.
  UPDATE form_builder_private.response_routes
  SET successful_submissions = successful_submissions + 1
  WHERE source_form_id = route.source_form_id
  RETURNING successful_submissions INTO sequence_number;

  IF sequence_number % route.every_n = 0 THEN
    NEW.form_id := route.target_form_id;
    NEW.answers := mapped;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION form_builder_private.route_new_response()
  FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE TRIGGER route_new_response
BEFORE INSERT ON public.responses
FOR EACH ROW EXECUTE FUNCTION form_builder_private.route_new_response();
