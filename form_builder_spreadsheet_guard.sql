CREATE OR REPLACE FUNCTION form_builder_private.is_unsafe_spreadsheet_value(raw_value text)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
STRICT
SET search_path = pg_catalog
AS $function$
  WITH cell AS (
    SELECT regexp_replace(
      regexp_replace(normalize(raw_value, NFKC),
        U&'^[[:space:][:cntrl:]''\00ad\034f\061c\180e\200b-\200f\202a-\202f\2060-\206f\feff]+', ''),
      '[[:space:]]+$', '') AS value
  )
  SELECT value ~ '^[=+@-]'
     AND value !~ '^[+-][0-9]+([.,][0-9]+)?%?$'
     AND regexp_replace(value, '[[:space:]()-]', '', 'g') !~ '^[+]8210[0-9]{8}$'
     AND value !~ '^@[[:alnum:]_.-]+$'
  FROM cell;
$function$;

CREATE OR REPLACE FUNCTION form_builder_private.block_sheet_formula_answers()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $function$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.answers IS NOT DISTINCT FROM OLD.answers THEN
    RETURN NEW;
  END IF;

  IF EXISTS (
    SELECT 1
    FROM jsonb_path_query(NEW.answers, 'strict $.** ? (@.type() == "string")') AS answer(value)
    WHERE form_builder_private.is_unsafe_spreadsheet_value(answer.value #>> '{}')
  ) THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Spreadsheet formulas are not allowed in form answers';
  END IF;
  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION form_builder_private.is_unsafe_spreadsheet_value(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION form_builder_private.block_sheet_formula_answers() FROM PUBLIC, anon, authenticated;

-- Run before duplicate checks and routing so a rejected answer does not count.
CREATE OR REPLACE TRIGGER block_sheet_formula_answers
BEFORE INSERT OR UPDATE OF answers ON public.responses
FOR EACH ROW EXECUTE FUNCTION form_builder_private.block_sheet_formula_answers();
