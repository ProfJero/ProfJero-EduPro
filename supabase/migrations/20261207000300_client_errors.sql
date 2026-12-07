-- Phase 0.5 · Error monitoring that stays free: phones report crashes (max N per device per
-- hour, set in Usage limits), rows are deleted after 14 days, and the Platform console
-- "Health" page shows the 20 most common errors and the iOS/Android version split.

create table if not exists public.client_errors (
  id bigint generated always as identity primary key,
  device_id text not null check (char_length(device_id) between 8 and 64),
  user_id uuid references auth.users (id) on delete set null,
  message text not null check (char_length(message) <= 500),
  stack text check (char_length(stack) <= 1000),
  url text check (char_length(url) <= 300),
  user_agent text check (char_length(user_agent) <= 300),
  os_name text check (char_length(os_name) <= 20),
  os_version text check (char_length(os_version) <= 20),
  app_version text check (char_length(app_version) <= 40),
  source text not null default 'app' check (source in ('app', 'boot')),
  created_at timestamptz not null default now()
);
create index if not exists client_errors_device_idx on public.client_errors (device_id, created_at desc);
create index if not exists client_errors_created_idx on public.client_errors (created_at desc);
alter table public.client_errors enable row level security;
drop policy if exists client_errors_admin_read on public.client_errors;
drop policy if exists client_errors_admin_delete on public.client_errors;
create policy client_errors_admin_read on public.client_errors for select to authenticated using ((select private.is_platform_admin()));
create policy client_errors_admin_delete on public.client_errors for delete to authenticated using ((select private.is_platform_admin()));
grant select, delete on public.client_errors to authenticated;

create or replace function private.parse_os(p_ua text, out os_name text, out os_version text)
language plpgsql immutable set search_path = '' as $$
declare m text[];
begin
  if p_ua ~ '(iPhone|iPad|iPod)' then
    m := regexp_match(p_ua, 'OS (\d+)[_.](\d+)'); os_name := 'iOS'; os_version := case when m is null then null else m[1] || '.' || m[2] end;
  elsif p_ua ~ 'Android' then
    m := regexp_match(p_ua, 'Android (\d+(?:\.\d+)?)'); os_name := 'Android'; os_version := m[1];
  elsif p_ua ~ 'Windows' then os_name := 'Windows';
  elsif p_ua ~ 'CrOS' then os_name := 'ChromeOS';
  elsif p_ua ~ 'Mac OS X' then os_name := 'macOS';
  elsif p_ua ~ 'Linux' then os_name := 'Linux';
  else os_name := 'Other';
  end if;
end $$;

-- Anyone (even before signing in) may report, but each device is capped per hour and the
-- whole platform at 3,000 a day so a broken release cannot flood the database.
drop function if exists public.report_client_error(text, text, text, text);
create or replace function public.report_client_error(p_message text, p_stack text default null, p_path text default null, p_release text default null,
  p_device text default null, p_user_agent text default null, p_source text default 'app')
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_l jsonb := private.limits('error_reports');
  v_ua text := left(coalesce(p_user_agent, current_setting('request.headers', true)::jsonb ->> 'user-agent', ''), 300);
  v_dev text := left(coalesce(nullif(btrim(p_device), ''), md5(v_ua || coalesce(current_setting('request.headers', true)::jsonb ->> 'x-forwarded-for', ''))), 64);
  v_os record;
begin
  if not coalesce((v_l ->> 'enabled')::boolean, true) or coalesce(btrim(p_message), '') = '' then return; end if;
  if char_length(v_dev) < 8 then v_dev := md5(v_dev); end if;
  if (select count(*) from public.client_errors e where e.device_id = v_dev and e.created_at > now() - interval '1 hour') >= coalesce((v_l ->> 'per_device_hour')::integer, 5) then return; end if;
  if (select count(*) from public.client_errors e where e.created_at > now() - interval '1 day') >= 3000 then return; end if;
  select * into v_os from private.parse_os(v_ua);
  insert into public.client_errors (device_id, user_id, message, stack, url, user_agent, os_name, os_version, app_version, source)
  values (v_dev, (select auth.uid()), left(p_message, 500), left(p_stack, 1000), left(p_path, 300), v_ua, v_os.os_name, v_os.os_version, left(p_release, 40),
    case when p_source = 'boot' then 'boot' else 'app' end);
exception when others then return;
end $$;
revoke execute on function public.report_client_error(text, text, text, text, text, text, text) from public;
grant execute on function public.report_client_error(text, text, text, text, text, text, text) to anon, authenticated;

-- Health page data, computed on demand (nothing extra stored).
create or replace function public.client_health(p_days integer default 14)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_since timestamptz := now() - make_interval(days => least(greatest(p_days, 1), 90));
begin
  perform private.require_admin();
  return jsonb_build_object(
    'total', (select count(*) from public.client_errors where created_at > v_since),
    'devices', (select count(distinct device_id) from public.client_errors where created_at > v_since),
    'boot_failures', (select count(*) from public.client_errors where created_at > v_since and source = 'boot'),
    'top', coalesce((select jsonb_agg(t order by (t ->> 'count')::int desc) from (
      select jsonb_build_object('message', min(e.message), 'count', count(*), 'devices', count(distinct e.device_id), 'last_seen', max(e.created_at),
        'url', (array_agg(e.url order by e.created_at desc))[1], 'stack', (array_agg(e.stack order by e.created_at desc))[1],
        'source', (array_agg(e.source order by e.created_at desc))[1],
        'os', (select jsonb_object_agg(k, n) from (select coalesce(x.os_name, '?') || coalesce(' ' || split_part(x.os_version, '.', 1), '') k, count(*) n
                from public.client_errors x where x.created_at > v_since and md5(x.message) = md5(min(e.message)) group by 1) o)) t
      from public.client_errors e where e.created_at > v_since group by md5(e.message) order by count(*) desc limit 20) q), '[]'::jsonb),
    'platforms', coalesce((select jsonb_agg(jsonb_build_object('os', os_name, 'version', ver, 'errors', n, 'devices', d) order by n desc) from (
      select coalesce(os_name, 'Other') os_name, coalesce(split_part(os_version, '.', 1), '—') ver, count(*) n, count(distinct device_id) d
      from public.client_errors where created_at > v_since group by 1, 2) p), '[]'::jsonb),
    'daily', coalesce((select jsonb_agg(jsonb_build_object('day', d, 'count', n) order by d) from (
      select (created_at at time zone 'Africa/Accra')::date d, count(*) n from public.client_errors where created_at > v_since group by 1) x), '[]'::jsonb)
  );
end $$;
revoke execute on function public.client_health(integer) from public, anon;
grant execute on function public.client_health(integer) to authenticated;

-- Daily cleanup: delete reports older than the retention set in Usage limits (default 14 days).
create or replace function private.cleanup_client_errors()
returns integer language sql security definer set search_path = '' as $$
  with d as (delete from public.client_errors where created_at < now() - make_interval(days => coalesce(private.limit_value('error_reports', 'keep_days')::integer, 14)) returning 1)
  select count(*)::integer from d;
$$;
revoke execute on function private.cleanup_client_errors() from public, anon, authenticated;
do $$ begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.unschedule(jobid) from cron.job where jobname = 'pje-client-errors-cleanup';
    perform cron.schedule('pje-client-errors-cleanup', '23 2 * * *', 'select private.cleanup_client_errors(); delete from public.app_errors where day < current_date - 14');
  end if;
exception when others then raise notice 'cleanup not scheduled: %', sqlerrm;
end $$;

-- Owner monitor counts the new table.
CREATE OR REPLACE FUNCTION public.owner_system_monitor()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v jsonb;
begin
  perform private.require_admin();
  select jsonb_build_object(
    'checked_at', now(),
    'database_bytes', pg_database_size(current_database()),
    'free_tier', jsonb_build_object('database_bytes', 500 * 1024 * 1024, 'mau', 50000, 'realtime_connections', 200, 'egress_gb', 5, 'storage_bytes', 1024 * 1024 * 1024),
    'auth_users', (select count(*) from auth.users),
    'mau_30d', (select count(*) from auth.users where last_sign_in_at > now() - interval '30 days'),
    'active_7d', (select count(*) from public.profiles where last_seen_at > now() - interval '7 days'),
    'online_15m', (select count(*) from public.profiles where last_seen_at > now() - interval '15 minutes'),
    'storage_bytes', coalesce((select sum((metadata ->> 'size')::bigint) from storage.objects), 0),
    'push_subscriptions', (select count(*) from public.push_subscriptions),
    'tables', (select coalesce(jsonb_agg(t order by (t ->> 'bytes')::bigint desc), '[]'::jsonb) from (
       select jsonb_build_object('name', c.relname, 'bytes', pg_total_relation_size(c.oid), 'rows', greatest(c.reltuples, 0)::bigint) t
       from pg_class c join pg_namespace n on n.oid = c.relnamespace
       where n.nspname = 'public' and c.relkind = 'r' order by pg_total_relation_size(c.oid) desc limit 15) x),
    'connections', (select count(*) from pg_stat_activity where datname = current_database()),
    'cron', (select coalesce(jsonb_agg(jsonb_build_object('job', j.jobname, 'schedule', j.schedule, 'active', j.active,
              'last_run', (select max(d.start_time) from cron.job_run_details d where d.jobid = j.jobid),
              'failures_24h', (select count(*) from cron.job_run_details d where d.jobid = j.jobid and d.status = 'failed' and d.start_time > now() - interval '24 hours'))), '[]'::jsonb) from cron.job j),
    'push_24h', (select jsonb_build_object('sent', count(*) filter (where status_code between 200 and 299), 'failed', count(*) filter (where status_code is null or status_code >= 300))
                 from net._http_response where created > now() - interval '24 hours'),
    'errors_today', (select count(*) from public.client_errors where created_at >= (now() at time zone 'Africa/Accra')::date::timestamptz),
    'notifications_7d', (select count(*) from public.notifications where created_at > now() - interval '7 days'),
    'ai_requests_today', (select coalesce(sum(requests), 0) from public.ai_usage where day = (now() at time zone 'Africa/Accra')::date)
  ) into v;
  return v;
end $function$;
