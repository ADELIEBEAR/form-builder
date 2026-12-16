-- Public pages now read a single published slug through public-form.
-- Retain the small legacy contract needed by external application widgets,
-- submit-response validation and the existing response INSERT policy.
revoke all privileges on table public.forms from anon;
revoke select (archived_at, background_url, cover_url, id, is_published, questions, settings, slug, theme_c1, theme_c2, title)
  on public.forms from anon;
grant select (id, slug, title, questions, is_published) on public.forms to anon;

drop policy if exists "form maker published projects are public" on public.form_maker_projects;
drop policy if exists "form maker published sites are public" on public.form_maker_sites;
alter policy "form maker owners read projects" on public.form_maker_projects
  to authenticated using ((select auth.uid()) = owner_id);
alter policy "form maker owners read sites" on public.form_maker_sites
  to authenticated using ((select auth.uid()) = owner_id);

revoke all privileges on table public.form_maker_projects, public.form_maker_sites from anon;
revoke select (id, owner_id, title, description, slug, pages, theme, settings, status, published_at)
  on public.form_maker_projects from anon;
revoke select (id, owner_id, title, slug, content, theme, settings, form_project_id, status, published_at, created_at, updated_at)
  on public.form_maker_sites from anon;

-- Roll back if an inherited or column grant still exposes a private field,
-- or if the submission permission check would lose its metadata lookup.
do $check$
begin
  if has_any_column_privilege('anon', 'public.form_maker_projects', 'select')
    or has_any_column_privilege('anon', 'public.form_maker_sites', 'select')
    or exists (
      select 1 from pg_attribute
      where attrelid = 'public.forms'::regclass and attnum > 0 and not attisdropped
        and has_column_privilege('anon', attrelid, attnum, 'select')
          <> (attname in ('id','slug','title','questions','is_published'))
    )
    or not exists (
      select 1 from pg_class where oid = 'public.forms'::regclass and relrowsecurity
    )
  then
    raise exception 'Unexpected application reader permissions';
  end if;
end
$check$;

notify pgrst, 'reload schema';
