-- Cost controls: every feature that can cost money (or eat free-tier quota) if misused gets
-- an on/off switch and editable limits in the Platform console (platform_settings `limits.<feature>`).
-- Limits are enforced here and in the API worker, never only in the browser.

-- Defaults (used when the owner has not changed a value).
create or replace function private.limit_defaults()
returns jsonb language sql immutable set search_path = '' as $$
  select '{
    "ai":           {"enabled": true,  "per_user_day": 20, "teacher_per_day": 40, "platform_day": 1500, "max_message_chars": 4000, "max_output_tokens": 8000},
    "uploads":      {"enabled": true,  "per_user_day": 20, "avatar_mb": 2, "course_media_mb": 50, "submission_mb": 10},
    "code_runner":  {"enabled": true,  "per_user_day": 60},
    "push":         {"enabled": true,  "per_user_day": 40},
    "email":        {"enabled": false, "platform_day": 250},
    "messages":     {"enabled": true,  "per_user_day": 300, "max_chars": 4000},
    "discussions":  {"enabled": true,  "per_user_day": 5},
    "presence":     {"enabled": true},
    "error_reports":{"enabled": true,  "per_device_hour": 5, "keep_days": 14}
  }'::jsonb;
$$;

create or replace function private.limits(p_feature text)
returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce(private.limit_defaults() -> p_feature, '{}'::jsonb)
      || coalesce((select s.value from public.platform_settings s where s.key = 'limits.' || p_feature and jsonb_typeof(s.value) = 'object'), '{}'::jsonb);
$$;
create or replace function private.feature_on(p_feature text)
returns boolean language sql stable security definer set search_path = '' as $$
  select coalesce((private.limits(p_feature) ->> 'enabled')::boolean, true);
$$;
create or replace function private.limit_value(p_feature text, p_field text)
returns numeric language sql stable security definer set search_path = '' as $$
  select nullif(private.limits(p_feature) ->> p_field, '')::numeric;
$$;

-- Owner edits are validated so a typo cannot break the platform.
create or replace function private.guard_limit_setting()
returns trigger language plpgsql security definer set search_path = '' as $$
declare k text; v jsonb; d jsonb;
begin
  if new.key not like 'limits.%' then return new; end if;
  d := private.limit_defaults() -> substr(new.key, 8);
  if d is null then raise exception 'Unknown limit %', new.key using errcode = '22023'; end if;
  if jsonb_typeof(new.value) <> 'object' then raise exception 'Limits must be an object' using errcode = '22023'; end if;
  for k, v in select * from jsonb_each(new.value) loop
    if not d ? k then raise exception 'Unknown setting % for %', k, new.key using errcode = '22023'; end if;
    if k = 'enabled' then
      if jsonb_typeof(v) <> 'boolean' then raise exception '% must be on or off', k using errcode = '22023'; end if;
    elsif jsonb_typeof(v) <> 'number' or (v #>> '{}')::numeric < 0 or (v #>> '{}')::numeric > 1000000 then
      raise exception '% must be a number from 0 to 1,000,000', k using errcode = '22023';
    end if;
  end loop;
  new.is_public := true; -- limits are shown to users (e.g. the upload size), they are not secret
  return new;
end $$;
drop trigger if exists platform_settings_limits on public.platform_settings;
create trigger platform_settings_limits before insert or update on public.platform_settings for each row execute function private.guard_limit_setting();

insert into public.platform_settings (key, value, is_public, description)
select 'limits.' || k, '{}'::jsonb, true, 'Usage limits & switch (empty = defaults)' from jsonb_object_keys(private.limit_defaults()) k
on conflict (key) do nothing;

-- Daily usage counters (tiny: one row per user per metric per day; kept 35 days).
create table if not exists public.usage_counters (
  user_id uuid not null references auth.users (id) on delete cascade,
  metric text not null check (char_length(metric) <= 40),
  day date not null default ((now() at time zone 'Africa/Accra')::date),
  count integer not null default 0,
  primary key (user_id, metric, day)
);
create index if not exists usage_counters_day_idx on public.usage_counters (day, metric);
alter table public.usage_counters enable row level security;
drop policy if exists usage_counters_select on public.usage_counters;
create policy usage_counters_select on public.usage_counters for select to authenticated
  using (user_id = (select auth.uid()) or (select private.is_platform_admin()));
grant select on public.usage_counters to authenticated;

-- Atomically count one use; returns whether it was allowed.
create or replace function private.consume(p_metric text, p_limit numeric, p_user uuid default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_user uuid := coalesce(p_user, (select auth.uid())); v_day date := (now() at time zone 'Africa/Accra')::date; v_count integer;
begin
  if v_user is null then return jsonb_build_object('allowed', true); end if;
  insert into public.usage_counters (user_id, metric, day, count) values (v_user, p_metric, v_day, 1)
  on conflict (user_id, metric, day) do update set count = public.usage_counters.count + 1
  returning count into v_count;
  if p_limit is not null and v_count > p_limit then
    update public.usage_counters set count = count - 1 where user_id = v_user and metric = p_metric and day = v_day;
    return jsonb_build_object('allowed', false, 'used', v_count - 1, 'limit', p_limit);
  end if;
  return jsonb_build_object('allowed', true, 'used', v_count, 'limit', p_limit, 'remaining', case when p_limit is null then null else p_limit - v_count end);
end $$;

-- Called by the API worker (as the signed-in user) before uploads and code runs.
create or replace function public.consume_quota(p_feature text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := private.require_user(); v_l jsonb; r jsonb;
begin
  if p_feature not in ('uploads', 'code_runner') then raise exception 'Unknown feature' using errcode = '22023'; end if;
  v_l := private.limits(p_feature);
  if not coalesce((v_l ->> 'enabled')::boolean, true) then
    return jsonb_build_object('allowed', false, 'reason', case p_feature when 'uploads' then 'File uploads are switched off for now.' else 'Running code on the server is switched off for now.' end, 'limits', v_l);
  end if;
  r := private.consume(p_feature, (v_l ->> 'per_user_day')::numeric, v_uid);
  if not (r ->> 'allowed')::boolean then
    return jsonb_build_object('allowed', false, 'reason', format('You have reached today''s limit of %s. It resets tomorrow.', r ->> 'limit'), 'limits', v_l);
  end if;
  return r || jsonb_build_object('limits', v_l);
end $$;
revoke execute on function public.consume_quota(text) from public, anon;
grant execute on function public.consume_quota(text) to authenticated;

-- AI: master switch, per-user caps (never above the plan's own limit), a platform-wide daily cap.
create or replace function public.ai_consume(p_tokens integer default 0)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := private.require_user();
  v_l jsonb := private.limits('ai');
  v_plan integer := private.feature_limit('ai_requests_per_day');
  v_enabled boolean := private.has_feature('ai_requests_per_day');
  v_teacher boolean;
  v_cap integer;
  v_limit integer;
  v_used integer;
  v_day date := (now() at time zone 'Africa/Accra')::date;
  v_busy boolean;
begin
  if not coalesce((v_l ->> 'enabled')::boolean, true)
     or exists (select 1 from public.platform_settings s where s.key = 'ai.enabled' and s.value = 'false'::jsonb) then
    return jsonb_build_object('allowed', false, 'reason', 'The AI Companion is switched off for now. Please try again later.');
  end if;
  if not v_enabled then return jsonb_build_object('allowed', false, 'reason', 'AI Companion is not included in your plan.'); end if;
  if (select coalesce(sum(u.requests), 0) from public.ai_usage u where u.day = v_day) >= coalesce((v_l ->> 'platform_day')::integer, 2147483647) then
    return jsonb_build_object('allowed', false, 'reason', 'The AI Companion has reached its limit for today across the platform. It will be back tomorrow.');
  end if;
  v_busy := exists (select 1 from public.assessment_attempts t join public.assessments a on a.id = t.assessment_id
                    where t.user_id = v_uid and t.status = 'in_progress' and a.kind <> 'practice' and (t.deadline_at is null or t.deadline_at > now()));
  if v_busy then return jsonb_build_object('allowed', false, 'reason', 'The AI Companion is paused while you have an assessment in progress. Good luck!'); end if;
  v_teacher := private.has_role('teacher') or exists (select 1 from public.school_memberships m where m.user_id = v_uid and m.status = 'active' and m.role in ('teacher', 'school_admin'))
       or exists (select 1 from public.class_teachers ct where ct.user_id = v_uid);
  v_cap := (v_l ->> case when v_teacher then 'teacher_per_day' else 'per_user_day' end)::integer;
  v_limit := case when v_plan is null then v_cap when v_cap is null then v_plan else least(v_plan, v_cap) end;
  insert into public.ai_usage (user_id, day, requests, tokens) values (v_uid, v_day, 0, 0) on conflict do nothing;
  select requests into v_used from public.ai_usage where user_id = v_uid and day = v_day for update;
  if v_limit is not null and v_used >= v_limit then
    return jsonb_build_object('allowed', false, 'reason', format('You have used all %s AI requests for today. Your allowance resets tomorrow.', v_limit), 'limit', v_limit, 'remaining', 0);
  end if;
  update public.ai_usage set requests = requests + 1, tokens = tokens + greatest(p_tokens, 0) where user_id = v_uid and day = v_day;
  return jsonb_build_object('allowed', true, 'limit', v_limit, 'remaining', case when v_limit is null then null else v_limit - v_used - 1 end, 'is_teacher', v_teacher,
    'max_message_chars', coalesce((v_l ->> 'max_message_chars')::integer, 4000), 'max_output_tokens', coalesce((v_l ->> 'max_output_tokens')::integer, 8000));
end $$;

-- Chat (class, group, course, live-session and discussion rooms): switch, length and daily cap.
create or replace function private.guard_message_quota()
returns trigger language plpgsql security definer set search_path = '' as $$
declare v_l jsonb := private.limits('messages'); r jsonb;
begin
  if (select auth.uid()) is null or new.kind = 'board' then return new; end if;
  if not coalesce((v_l ->> 'enabled')::boolean, true) and not private.can_moderate_room(new.room_type, new.room_id) then
    raise exception 'Chat is switched off for now.' using errcode = 'P0001';
  end if;
  if char_length(new.body) > coalesce((v_l ->> 'max_chars')::integer, 4000) then
    raise exception 'Messages can be at most % characters.', (v_l ->> 'max_chars') using errcode = '22023';
  end if;
  if private.can_moderate_room(new.room_type, new.room_id) then return new; end if; -- teachers are not capped
  r := private.consume('messages', (v_l ->> 'per_user_day')::numeric);
  if not (r ->> 'allowed')::boolean then
    raise exception 'You have sent the most messages allowed today (%). Try again tomorrow.', r ->> 'limit' using errcode = 'P0001';
  end if;
  return new;
end $$;
drop trigger if exists classroom_messages_quota on public.classroom_messages;
create trigger classroom_messages_quota before insert on public.classroom_messages for each row execute function private.guard_message_quota();

-- New discussions per day.
create or replace function private.guard_space_quota()
returns trigger language plpgsql security definer set search_path = '' as $$
declare v_l jsonb := private.limits('discussions'); r jsonb;
begin
  if (select auth.uid()) is null or (select private.is_platform_admin()) then return new; end if;
  if not coalesce((v_l ->> 'enabled')::boolean, true) then raise exception 'Starting new discussions is switched off for now.' using errcode = 'P0001'; end if;
  r := private.consume('discussions', (v_l ->> 'per_user_day')::numeric);
  if not (r ->> 'allowed')::boolean then
    raise exception 'You can start up to % discussions a day.', r ->> 'limit' using errcode = 'P0001';
  end if;
  return new;
end $$;
drop trigger if exists discussion_spaces_quota on public.discussion_spaces;
create trigger discussion_spaces_quota before insert on public.discussion_spaces for each row execute function private.guard_space_quota();

-- Web push: switch and per-user daily cap (the in-app notification is always kept).
create or replace function private.trg_push_dispatch()
returns trigger language plpgsql security definer set search_path = '' as $$
declare v_url text := private.config('api_url'); v_secret text := private.config('worker_secret'); v_subs jsonb; v_l jsonb; r jsonb;
begin
  if v_url is null or v_secret is null then return new; end if;
  v_l := private.limits('push');
  if not coalesce((v_l ->> 'enabled')::boolean, true) then return new; end if;
  select jsonb_agg(jsonb_build_object('endpoint', s.endpoint, 'keys', jsonb_build_object('p256dh', s.p256dh, 'auth', s.auth)))
    into v_subs from public.push_subscriptions s where s.user_id = new.user_id;
  if v_subs is null then return new; end if;
  r := private.consume('push', (v_l ->> 'per_user_day')::numeric, new.user_id);
  if not (r ->> 'allowed')::boolean then return new; end if;
  perform net.http_post(
    url := v_url || '/api/push/dispatch',
    body := jsonb_build_object('subscriptions', v_subs, 'notification',
      jsonb_build_object('id', new.id, 'title', new.title, 'body', coalesce(new.body, ''), 'link', coalesce(new.link, '/notifications'), 'type', new.type)),
    headers := jsonb_build_object('content-type', 'application/json', 'x-worker-secret', v_secret),
    timeout_milliseconds := 5000);
  return new;
exception when others then
  return new; -- push is best-effort; never block the notification itself
end $$;

-- Usage overview for the console (today and the last 7 days).
create or replace function public.usage_overview()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_day date := (now() at time zone 'Africa/Accra')::date;
begin
  perform private.require_admin();
  return jsonb_build_object(
    'day', v_day,
    'metrics', coalesce((select jsonb_object_agg(metric, jsonb_build_object('today', today, 'week', week, 'users_today', users_today, 'at_limit', at_limit)) from (
      select c.metric,
        sum(c.count) filter (where c.day = v_day) as today,
        sum(c.count) as week,
        count(distinct c.user_id) filter (where c.day = v_day) as users_today,
        count(*) filter (where c.day = v_day and c.count >= coalesce(private.limit_value(case c.metric when 'code_runner' then 'code_runner' else c.metric end, 'per_user_day'), 2147483647)) as at_limit
      from public.usage_counters c where c.day > v_day - 7 group by c.metric) m), '{}'::jsonb),
    'ai', (select jsonb_build_object('today', coalesce(sum(u.requests) filter (where u.day = v_day), 0), 'week', coalesce(sum(u.requests), 0),
            'tokens_week', coalesce(sum(u.tokens), 0), 'users_today', count(distinct u.user_id) filter (where u.day = v_day and u.requests > 0))
           from public.ai_usage u where u.day > v_day - 7),
    'notifications_today', (select count(*) from public.notifications n where n.created_at >= v_day::timestamptz)
  );
end $$;
revoke execute on function public.usage_overview() from public, anon;
grant execute on function public.usage_overview() to authenticated;

-- Housekeeping: drop counters older than 35 days (daily, with the other cleanup jobs).
create or replace function private.cleanup_usage_counters()
returns integer language sql security definer set search_path = '' as $$
  with d as (delete from public.usage_counters where day < (now() at time zone 'Africa/Accra')::date - 35 returning 1) select count(*)::integer from d;
$$;
do $$ begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.unschedule(jobid) from cron.job where jobname = 'pje-usage-cleanup';
    perform cron.schedule('pje-usage-cleanup', '17 2 * * *', 'select private.cleanup_usage_counters()');
  end if;
exception when others then raise notice 'cleanup not scheduled: %', sqlerrm;
end $$;

revoke execute on function private.limits(text), private.feature_on(text), private.limit_value(text, text), private.consume(text, numeric, uuid),
  private.cleanup_usage_counters() from public, anon, authenticated;
