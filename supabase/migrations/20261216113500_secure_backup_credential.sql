-- The sheet writer has its own credential. No existing API or database key
-- is sent to Google. Only the SHA-256 fingerprint belongs in the script.
select vault.create_secret(encode(extensions.gen_random_bytes(32), 'hex'), 'sheets_ingress_v1')
where not exists (select 1 from vault.secrets where name = 'sheets_ingress_v1');

create function public.sheet_writer_credential_v1()
returns text
language sql
stable
security invoker
set search_path = ''
as $$
  select decrypted_secret from vault.decrypted_secrets
  where name = 'sheets_ingress_v1' and current_user = 'service_role'
$$;

revoke all on function public.sheet_writer_credential_v1() from public, anon, authenticated;
grant execute on function public.sheet_writer_credential_v1() to service_role;
