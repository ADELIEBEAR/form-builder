-- Only the two submission servers set x-fb-traffic. This is a throttle,
-- not an authorization mechanism; the existing insert policies still apply.
create table form_builder_private.script_submission_windows (
  channel text not null,
  form uuid not null,
  recent timestamptz[] not null,
  primary key (channel, form)
);
alter table form_builder_private.script_submission_windows enable row level security;
revoke all on form_builder_private.script_submission_windows from public, anon, authenticated;

create function form_builder_private.guard_submission_burst()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  traffic text := nullif(current_setting('request.headers', true), '')::jsonb ->> 'x-fb-traffic';
  target uuid;
  contact text;
  questions jsonb;
  phones text[];
  recent_times timestamptz[];
  cutoff timestamptz;
begin
  if traffic is null or traffic not in ('form', 'script') then return new; end if;

  -- This trigger runs after form_maker_submissions_classify_quality, and
  -- before response routing. Never group different people by a shared IP.
  if tg_table_name = 'form_maker_submissions' then
    target := new.project_id;
    contact := nullif(new.identity_fingerprint, '');
  elsif tg_table_name = 'responses' then
    target := new.form_id;
    select f.questions into questions from public.forms f where f.id = target;
    phones := form_builder_private.response_phone_values(new.answers, questions);
    contact := phones[1];
  else
    raise exception 'unexpected submission source';
  end if;

  if contact is not null then
    perform pg_advisory_xact_lock(hashtextextended(tg_table_name || target::text || contact, 0));
    cutoff := clock_timestamp() - interval '2 minutes';
    if tg_table_name = 'form_maker_submissions' then
      if exists (select 1 from public.form_maker_submissions s
                 where s.project_id = target and s.identity_fingerprint = contact
                   and s.submitted_at > cutoff offset 2) then
        raise sqlstate 'PT429' using message = 'Too many submissions';
      end if;
    elsif exists (select 1 from public.responses r
                  where r.form_id = target and r.submitted_at > cutoff
                    and form_builder_private.response_phone_values(r.answers, questions) && phones
                  offset 2) then
      raise sqlstate 'PT429' using message = 'Too many submissions';
    end if;
  end if;

  -- At most five timestamps per form, never IPs, user agents, or answers.
  if traffic = 'script' then
    insert into form_builder_private.script_submission_windows values (tg_table_name, target, '{}')
      on conflict do nothing;
    select recent into recent_times from form_builder_private.script_submission_windows
      where channel = tg_table_name and form = target for update;
    cutoff := clock_timestamp() - interval '1 minute';
    recent_times := array(select t from unnest(recent_times) as t where t > cutoff);
    if cardinality(recent_times) >= 5 then
      raise sqlstate 'PT429' using message = 'Too many submissions';
    end if;
    update form_builder_private.script_submission_windows
      set recent = array_append(recent_times, clock_timestamp())
      where channel = tg_table_name and form = target;
  end if;
  return new;
end;
$$;
revoke all on function form_builder_private.guard_submission_burst() from public, anon, authenticated;

create trigger guard_submission_burst before insert on public.responses
  for each row execute function form_builder_private.guard_submission_burst();
create trigger guard_submission_burst before insert on public.form_maker_submissions
  for each row execute function form_builder_private.guard_submission_burst();
