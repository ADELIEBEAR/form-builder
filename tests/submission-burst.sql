-- Disposable empty test database only. Run with psql -v ON_ERROR_STOP=1.
begin;
create role anon;
create role authenticated;
create schema form_builder_private;
create table public.forms(id uuid primary key,questions jsonb);
create table public.responses(id bigint generated always as identity,form_id uuid,answers jsonb,ip_address inet, submitted_at timestamptz default now());
create table public.form_maker_submissions(project_id uuid,identity_fingerprint text,submitted_at timestamptz default now());
create function form_builder_private.response_phone_values(answers jsonb,questions jsonb) returns text[] language sql immutable as $$ select array_remove(array[nullif(regexp_replace(answers->>'phone','[^0-9]','','g'),'')],null) $$;
\ir ../supabase/migrations/20261216122730_guard_repeated_submissions.sql
do $test$
declare
 a uuid := gen_random_uuid();
 b uuid := gen_random_uuid();
 i int;
begin
 insert into public.forms values (a, '[]'), (b,'[]');
 perform set_config('request.headers','{"x-fb-traffic":"form"}',true);
 for i in 1..3 loop
   insert into public.responses(form_id,answers,ip_address) values (a,'{"phone":"010-0000-1111"}',inet '192.0.2.0'+i);
   insert into public.form_maker_submissions values (a, 'same');
 end loop;
 begin
   insert into public.responses(form_id,answers,ip_address) values(a,'{"phone":"01000001111"}','198.51.100.4');
   raise exception 'rotated IP allowed repeated phone';
 exception when sqlstate 'PT429' then null; end;
 begin
   insert into public.form_maker_submissions values (a, 'same');
   raise exception 'maker repeated identity allowed';
 exception when sqlstate 'PT429' then null; end;
 insert into public.responses(form_id,answers) values (b,'{"phone":"01000001111"}');
 insert into public.form_maker_submissions values (b,'same');
 update public.responses set submitted_at=now()-interval '121 seconds';
 update public.form_maker_submissions set submitted_at=now()-interval '121 seconds';
 insert into public.responses(form_id,answers) values (a,'{"phone":"010-0000-1111"}');
 insert into public.form_maker_submissions values (a,'same');
 perform set_config('request.headers','{"x-fb-traffic":"script"}',true);
 for i in 1..5 loop
    insert into public.responses(form_id,answers,ip_address) values(a,jsonb_build_object('phone','0108888777'||i),inet '198.51.100.0'+i);
    insert into public.form_maker_submissions values (a,'key'||i);
 end loop;
 begin
   insert into public.responses(form_id,answers) values(a,'{}');
   raise exception 'script burst allowed';
 exception when sqlstate 'PT429' then null; end;
 begin
   insert into public.form_maker_submissions values (a, 'new');
   raise exception 'maker script burst allowed';
 exception when sqlstate 'PT429' then null; end;
 insert into public.form_maker_submissions values (b,'second-form');
 update form_builder_private.script_submission_windows set recent=array[now()-interval '61 seconds'];
 insert into public.responses(form_id,answers) values(a,'{}');
 insert into public.form_maker_submissions values (a,'after-reset');
 perform set_config('request.headers','{"x-fb-traffic":"form"}',true);
 for i in 1..100 loop
   insert into public.responses(form_id,answers,ip_address) values(a,jsonb_build_object('phone','0106888'||lpad(i::text,4,'0')),'192.0.2.20');
   insert into public.form_maker_submissions values (a,'browser'||i);
 end loop;
 if exists (select 1 from form_builder_private.script_submission_windows where cardinality(recent)<>1) then raise exception 'browser consumed script limit'; end if;
end;
$test$;
select (select count(*) from public.responses) as builder, (select count(*) from public.form_maker_submissions) as maker;
rollback;
