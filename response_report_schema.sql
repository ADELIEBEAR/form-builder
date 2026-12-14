-- Report only: never change the stored source address.
create view public.response_report with (security_invoker = true) as
select r.id, r.form_id, r.answers, r.submitted_at,
  case
    -- Both the time window and a recorded relay must match. Restored addresses pass through.
    when r.submitted_at >= timestamptz '2026-12-13 07:14:21+09'
     and r.submitted_at <  timestamptz '2026-12-14 10:19:56.675+09'
     and r.ip_address in (inet '0.0.0.0' + 311503552, inet '0.0.0.0' + 50369354)
    then '_'
    else host(r.ip_address)
  end as ip_display
from public.responses r;

revoke all on public.response_report from public, anon, authenticated;
grant select on public.response_report to authenticated;
comment on column public.response_report.ip_display is
  'Unverified client IPs display as _. Original addresses remain in responses.ip_address.';
