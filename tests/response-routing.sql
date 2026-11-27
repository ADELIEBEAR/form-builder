-- Run against the database after response_routing_schema.sql, before activation.
-- Fixtures, assertions and all side effects stay inside this rolled-back transaction.
BEGIN;
SET LOCAL statement_timeout = '20s';

DO $$
DECLARE
  owner_id uuid;
  source_id uuid := gen_random_uuid();
  target_id uuid := gen_random_uuid();
  other_id uuid := gen_random_uuid();
  historic_id uuid;
  inserted public.responses%ROWTYPE;
  original public.responses%ROWTYPE;
  source_questions jsonb := '[{"label":"Materials","type":"multiple","required":true,"options":["AI, chips","Book"]},{"label":"Name","type":"short","required":true},{"label":"Phone","type":"phone","required":true}]';
  target_questions jsonb := '[{"label":"Requested materials","type":"multiple","required":true,"options":["AI, chips","Book"]},{"label":"Nickname","type":"short","required":true},{"label":"Contact","type":"phone","required":true}]';
  fields jsonb := '{"Materials":"Requested materials","Name":"Nickname","Phone":"Contact"}';
  answers jsonb := '{"Materials":"AI, chips, Book","Name":" QA applicant ","Phone":"010-0000-0000","_ts":"fixture time","_formTitle":"Original title"}';
  expected jsonb := '{"Requested materials":"AI, chips, Book","Nickname":" QA applicant ","Contact":"010-0000-0000","_ts":"fixture time"}';
  test_count integer := 0;
BEGIN
  SELECT user_id INTO STRICT owner_id FROM public.forms WHERE slug = 'form-baiyw';
  INSERT INTO public.forms (id, user_id, title, questions, is_published)
  VALUES (source_id, owner_id, 'Routing source fixture', source_questions, true),
         (target_id, owner_id, 'Routing target fixture', target_questions, true),
         (other_id, owner_id, 'Unrelated fixture', source_questions, true);
  INSERT INTO public.responses (form_id, answers) VALUES (source_id, answers)
  RETURNING * INTO original;
  historic_id := original.id;
  INSERT INTO form_builder_private.response_routes
    (source_form_id, target_form_id, source_questions, target_questions, field_map, enabled)
  VALUES (source_id, target_id, source_questions, target_questions, fields, true);

  IF form_builder_private.map_routed_answers(answers, fields) IS DISTINCT FROM expected THEN
    RAISE EXCEPTION 'Mapping changed actual answers or metadata';
  END IF;
  test_count := test_count + 1;

  IF form_builder_private.map_routed_answers(NULL, fields) IS NOT NULL
     OR form_builder_private.map_routed_answers('[]', fields) IS NOT NULL
     OR form_builder_private.map_routed_answers(answers, '{}') IS NOT NULL
     OR form_builder_private.map_routed_answers(answers, '{"Name":"Nickname","Phone":"Nickname","Materials":"Requested materials"}') IS NOT NULL
     OR form_builder_private.map_routed_answers(answers, '{"Name":"_ts","Phone":"Contact","Materials":"Requested materials"}') IS NOT NULL
     OR form_builder_private.map_routed_answers(answers || '{"Phone":42}'::jsonb, fields) IS NOT NULL
     OR form_builder_private.map_routed_answers(answers || '{"Name":null}'::jsonb, fields) IS NOT NULL THEN
    RAISE EXCEPTION 'Unsafe answer mapping was accepted';
  END IF;
  test_count := test_count + 7;

  FOR i IN 1..30 LOOP
    INSERT INTO public.responses (form_id, answers, ip_address)
    VALUES (source_id, answers, '192.0.2.1') RETURNING * INTO inserted;
    IF inserted.form_id <> (CASE WHEN i % 3 = 0 THEN target_id ELSE source_id END)
       OR inserted.answers <> (CASE WHEN i % 3 = 0 THEN expected ELSE answers END)
       OR inserted.ip_address <> '192.0.2.1'::inet THEN
      RAISE EXCEPTION 'Unexpected destination, answers or IP at submission %', i;
    END IF;
    test_count := test_count + 1;
  END LOOP;

  SELECT * INTO inserted FROM public.responses WHERE id = historic_id;
  IF inserted IS DISTINCT FROM original THEN RAISE EXCEPTION 'Existing response changed'; END IF;
  test_count := test_count + 1;

  INSERT INTO public.responses (form_id, answers) VALUES (target_id, expected) RETURNING * INTO inserted;
  IF inserted.form_id <> target_id OR inserted.answers <> expected THEN RAISE EXCEPTION 'Direct target submission changed'; END IF;
  INSERT INTO public.responses (form_id, answers) VALUES (other_id, answers) RETURNING * INTO inserted;
  IF inserted.form_id <> other_id OR inserted.answers <> answers THEN RAISE EXCEPTION 'Unrelated submission changed'; END IF;
  test_count := test_count + 2;

  -- Real constraint failure after the BEFORE trigger must not consume a number.
  BEGIN
    INSERT INTO public.responses (id, form_id, answers) VALUES (historic_id, source_id, answers);
    RAISE EXCEPTION 'Duplicate primary key unexpectedly accepted';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  IF (SELECT successful_submissions FROM form_builder_private.response_routes WHERE source_form_id = source_id) <> 30 THEN
    RAISE EXCEPTION 'Failed insert consumed a sequence number';
  END IF;
  test_count := test_count + 1;

  -- Unknown/missing answers are kept on the original form, never fabricated.
  FOREACH answers IN ARRAY ARRAY[
    answers || '{"Unexpected":"keep this"}'::jsonb,
    answers - 'Phone', answers || '{"Name":""}'::jsonb
  ] LOOP
    INSERT INTO public.responses (form_id, answers) VALUES (source_id, answers) RETURNING * INTO inserted;
    IF inserted.form_id <> source_id OR inserted.answers <> answers THEN RAISE EXCEPTION 'Incomplete mapping lost data'; END IF;
    test_count := test_count + 1;
  END LOOP;
  answers := original.answers;

  FOR i IN 1..5 LOOP
    IF i = 1 THEN UPDATE public.forms SET questions = questions || '[{"label":"New consent","type":"legal","required":true}]'::jsonb WHERE id = target_id;
    ELSIF i = 2 THEN UPDATE public.forms SET questions = target_questions, is_published = false WHERE id = target_id;
    ELSIF i = 3 THEN UPDATE public.forms SET is_published = true, archived_at = now() WHERE id = target_id;
    ELSIF i = 4 THEN
      UPDATE public.forms SET archived_at = NULL WHERE id = target_id;
      UPDATE public.forms SET questions = '[]'::jsonb WHERE id = source_id;
    ELSE
      UPDATE public.forms SET questions = source_questions WHERE id = source_id;
      UPDATE form_builder_private.response_routes SET enabled = false WHERE source_form_id = source_id;
    END IF;
    INSERT INTO public.responses (form_id, answers) VALUES (source_id, answers) RETURNING * INTO inserted;
    IF inserted.form_id <> source_id OR inserted.answers <> answers THEN RAISE EXCEPTION 'Unsafe route did not fall back at %', i; END IF;
    test_count := test_count + 1;
  END LOOP;
  IF (SELECT successful_submissions FROM form_builder_private.response_routes WHERE source_form_id = source_id) <> 30 THEN
    RAISE EXCEPTION 'Unrelated or ineligible insert advanced the counter';
  END IF;
  UPDATE form_builder_private.response_routes SET enabled = true WHERE source_form_id = source_id;

  UPDATE public.forms SET user_id = (
    SELECT user_id FROM public.forms WHERE user_id <> owner_id LIMIT 1
  ) WHERE id = target_id;
  INSERT INTO public.responses (form_id, answers) VALUES (source_id, answers) RETURNING * INTO inserted;
  IF inserted.form_id <> source_id THEN RAISE EXCEPTION 'Cross-owner routing was accepted'; END IF;
  UPDATE public.forms SET user_id = owner_id WHERE id = target_id;
  UPDATE public.forms SET archived_at = now() WHERE id = source_id;
  INSERT INTO public.responses (form_id, answers) VALUES (source_id, answers) RETURNING * INTO inserted;
  IF inserted.form_id <> source_id THEN RAISE EXCEPTION 'Archived source was routed'; END IF;
  UPDATE public.forms SET archived_at = NULL WHERE id = source_id;
  test_count := test_count + 2;

  -- A changed authenticated owner cannot route data across accounts.
  PERFORM set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-000000000001"}', true);
  INSERT INTO public.responses (form_id, answers) VALUES (source_id, answers) RETURNING * INTO inserted;
  IF inserted.form_id <> source_id THEN RAISE EXCEPTION 'Owner guard failed'; END IF;
  PERFORM set_config('request.jwt.claims', '{}', true);
  test_count := test_count + 1;

  -- Exercise the unchanged production INSERT policy as an anonymous caller.
  PERFORM set_config('request.headers', '{}', true);
  BEGIN
    EXECUTE 'SET LOCAL ROLE anon';
    INSERT INTO public.responses (form_id, answers) VALUES (source_id, answers);
    RAISE EXCEPTION 'Missing server token unexpectedly accepted';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  EXECUTE 'RESET ROLE';
  IF (SELECT successful_submissions FROM form_builder_private.response_routes WHERE source_form_id = source_id) <> 30 THEN
    RAISE EXCEPTION 'RLS rejection consumed a sequence number';
  END IF;
  test_count := test_count + 1;

  FOR i IN 31..33 LOOP
    INSERT INTO public.responses (form_id, answers) VALUES (source_id, answers) RETURNING * INTO inserted;
    IF inserted.form_id <> (CASE WHEN i % 3 = 0 THEN target_id ELSE source_id END) THEN
      RAISE EXCEPTION 'Counter did not resume after a rejected insert';
    END IF;
    test_count := test_count + 1;
  END LOOP;
  IF has_schema_privilege('anon', 'form_builder_private', 'USAGE')
     OR has_table_privilege('authenticated', 'form_builder_private.response_routes', 'UPDATE')
     OR has_function_privilege('anon', 'form_builder_private.route_new_response()', 'EXECUTE') THEN
    RAISE EXCEPTION 'Private routing configuration is exposed';
  END IF;
  test_count := test_count + 1;
  PERFORM set_config('routing_test.result', jsonb_build_object('passed', test_count, 'fixture_rows_persisted', 0)::text, true);
END;
$$;
SELECT current_setting('routing_test.result')::jsonb AS routing_test_result;
ROLLBACK;
