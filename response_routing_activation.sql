-- Run after response_routing_schema.sql and its rollback-only integration test.
-- Idempotent: rerunning does not reset the counter or alter existing responses.
DO $$
DECLARE
  source_form public.forms%ROWTYPE;
  target_form public.forms%ROWTYPE;
  source_question jsonb;
  target_question jsonb;
  field_map jsonb := '{}'::jsonb;
  reserved text[] := ARRAY['_ts', '_formTitle', '__proto__', 'constructor', 'prototype'];
  existing_route form_builder_private.response_routes%ROWTYPE;
BEGIN
  SELECT * INTO STRICT source_form FROM public.forms WHERE slug = 'form-baiyw';
  SELECT * INTO STRICT target_form FROM public.forms WHERE slug = 'form-6ex31';
  IF source_form.user_id <> target_form.user_id
     OR NOT source_form.is_published OR NOT target_form.is_published
     OR source_form.archived_at IS NOT NULL OR target_form.archived_at IS NOT NULL
     OR jsonb_array_length(source_form.questions) <> 3
     OR jsonb_array_length(target_form.questions) <> 3
     OR source_form.settings -> 'divert' IS NOT NULL THEN
    RAISE EXCEPTION 'Routing prerequisites changed; review the two forms first';
  END IF;

  FOR i IN 0..2 LOOP
    source_question := source_form.questions -> i;
    target_question := target_form.questions -> i;
    IF source_question ->> 'type' IS DISTINCT FROM (ARRAY['multiple', 'short', 'phone'])[i + 1]
       OR source_question ->> 'type' IS DISTINCT FROM target_question ->> 'type'
       OR source_question -> 'options' IS DISTINCT FROM target_question -> 'options'
       OR source_question -> 'required' IS DISTINCT FROM 'true'::jsonb
       OR target_question -> 'required' IS DISTINCT FROM 'true'::jsonb
       OR coalesce(source_question ->> 'other', 'false') <> 'false'
       OR coalesce(target_question ->> 'other', 'false') <> 'false'
       OR coalesce(source_question ->> 'optionDetail', 'false') <> 'false'
       OR coalesce(target_question ->> 'optionDetail', 'false') <> 'false'
       OR coalesce(source_question -> 'branches', '[]'::jsonb) <> '[]'::jsonb
       OR coalesce(target_question -> 'branches', '[]'::jsonb) <> '[]'::jsonb
       OR coalesce(source_question ->> 'label', '') = ''
       OR coalesce(target_question ->> 'label', '') = ''
       OR source_question ->> 'label' = ANY(reserved)
       OR target_question ->> 'label' = ANY(reserved)
       OR field_map ? (source_question ->> 'label')
       OR EXISTS (SELECT 1 FROM jsonb_each_text(field_map) f
                  WHERE f.value = target_question ->> 'label') THEN
      RAISE EXCEPTION 'Question mapping changed; refusing to guess answers';
    END IF;
    field_map := field_map || jsonb_build_object(
      source_question ->> 'label', target_question ->> 'label');
  END LOOP;

  INSERT INTO form_builder_private.response_routes (
    source_form_id, target_form_id, every_n, source_questions,
    target_questions, field_map, enabled, activated_at
  ) VALUES (
    source_form.id, target_form.id, 3, source_form.questions,
    target_form.questions, field_map, true, clock_timestamp()
  ) ON CONFLICT (source_form_id) DO NOTHING;

  SELECT * INTO STRICT existing_route FROM form_builder_private.response_routes
  WHERE source_form_id = source_form.id;
  IF existing_route.target_form_id <> target_form.id OR existing_route.every_n <> 3
     OR NOT existing_route.enabled
     OR existing_route.source_questions <> source_form.questions
     OR existing_route.target_questions <> target_form.questions
     OR existing_route.field_map <> field_map THEN
    RAISE EXCEPTION 'An existing route differs; its settings and counter were preserved';
  END IF;
END;
$$;
