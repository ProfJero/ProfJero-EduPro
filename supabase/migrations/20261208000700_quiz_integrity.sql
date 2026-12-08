-- Phase 1.8a · Quiz integrity, behind features.quiz_integrity (off by default).
-- * assessments.integrity: the teacher's settings (question pool, block copy, watermark, full screen,
--   hide questions on leave, leave limit, warn or submit at the limit). Platform admins set the
--   defaults in platform_settings `integrity.defaults`; an assessment's own choices override them.
-- * attempt_events: what happened during an attempt (left the quiz, left full screen, copy/paste,
--   resize, offline, rejoined). Sent with the batched answer saves; max 200 per attempt; 90 days.
-- * A leave shorter than 3 seconds (pulling down the notification bar) is recorded but never counts.
--   Network problems never count against the student.
-- * Teachers and admins of the assessment read events; learners never do (they only get their count).

insert into public.platform_settings (key, value, is_public, description)
values ('features.quiz_integrity', 'false'::jsonb, true, 'Phase 1.8 · Quiz integrity: question pools, copy blocking, watermark, leave warnings and an event timeline for teachers')
on conflict (key) do nothing;

-- ---------------------------------------------------------------------------
-- Settings: validated on the server whatever the page sends.
create or replace function private.clean_integrity(p jsonb, p_defaults boolean default false)
returns jsonb language plpgsql immutable set search_path = '' as $$
declare k text; v_out jsonb := '{}'::jsonb; n numeric;
begin
  if p is null or p = 'null'::jsonb then return '{}'::jsonb; end if;
  if jsonb_typeof(p) <> 'object' then raise exception 'Integrity settings must be an object' using errcode = '22023'; end if;
  for k in select jsonb_object_keys(p) loop
    if k not in ('pool_size', 'block_copy', 'watermark', 'fullscreen', 'hide_on_leave', 'leave_limit', 'on_limit') then
      raise exception 'Unknown integrity setting %', k using errcode = '22023';
    end if;
  end loop;
  foreach k in array array['block_copy', 'watermark', 'fullscreen', 'hide_on_leave'] loop
    if p ? k then
      if jsonb_typeof(p -> k) <> 'boolean' then raise exception 'Integrity setting % must be on or off', k using errcode = '22023'; end if;
      v_out := v_out || jsonb_build_object(k, p -> k);
    end if;
  end loop;
  if p ? 'leave_limit' then
    if jsonb_typeof(p -> 'leave_limit') <> 'number' then raise exception 'Leave limit must be a number' using errcode = '22023'; end if;
    n := (p ->> 'leave_limit')::numeric;
    if n <> trunc(n) or n < 1 or n > 20 then raise exception 'Leave limit must be a whole number from 1 to 20' using errcode = '22023'; end if;
    v_out := v_out || jsonb_build_object('leave_limit', n::integer);
  end if;
  if p ? 'on_limit' then
    if coalesce(p ->> 'on_limit', '') not in ('warn', 'submit') then raise exception 'At the limit: choose warn or submit' using errcode = '22023'; end if;
    v_out := v_out || jsonb_build_object('on_limit', p ->> 'on_limit');
  end if;
  if p ? 'pool_size' and jsonb_typeof(p -> 'pool_size') <> 'null' then
    if p_defaults then raise exception 'Question pools are set on each assessment, not as a default' using errcode = '22023'; end if;
    if jsonb_typeof(p -> 'pool_size') <> 'number' then raise exception 'Pool size must be a number' using errcode = '22023'; end if;
    n := (p ->> 'pool_size')::numeric;
    if n <> trunc(n) or n < 1 or n > 500 then raise exception 'Pool size must be a whole number from 1 to 500' using errcode = '22023'; end if;
    v_out := v_out || jsonb_build_object('pool_size', n::integer);
  end if;
  return v_out;
end $$;
revoke execute on function private.clean_integrity(jsonb, boolean) from public, anon, authenticated;

alter table public.assessments add column if not exists integrity jsonb not null default '{}'::jsonb;
alter table public.assessments add constraint assessments_integrity_size check (pg_column_size(integrity) < 2000);

create or replace function private.guard_assessment_integrity()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  new.integrity := private.clean_integrity(new.integrity, false);
  return new;
end $$;
drop trigger if exists assessments_integrity on public.assessments;
create trigger assessments_integrity before insert or update of integrity on public.assessments
  for each row execute function private.guard_assessment_integrity();

-- Admin defaults (public, so the settings screen can show them without another request).
create or replace function private.guard_integrity_defaults()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.key <> 'integrity.defaults' then return new; end if;
  new.value := private.clean_integrity(new.value, true);
  new.is_public := true;
  return new;
end $$;
drop trigger if exists platform_settings_integrity on public.platform_settings;
create trigger platform_settings_integrity before insert or update on public.platform_settings
  for each row execute function private.guard_integrity_defaults();

insert into public.platform_settings (key, value, is_public, description)
values ('integrity.defaults', '{"block_copy": true, "watermark": true, "fullscreen": false, "hide_on_leave": true, "leave_limit": 3, "on_limit": "warn"}'::jsonb,
        true, 'Phase 1.8 · Default quiz integrity settings (teachers can change them per assessment)')
on conflict (key) do nothing;

-- The settings in force for an assessment, or null while the switch is off.
create or replace function private.integrity_settings(p_assessment uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  select case when private.feature_enabled('quiz_integrity') then
    '{"block_copy": false, "watermark": false, "fullscreen": false, "hide_on_leave": false, "leave_limit": 3, "on_limit": "warn"}'::jsonb
    || coalesce((select s.value - 'pool_size' from public.platform_settings s where s.key = 'integrity.defaults'), '{}'::jsonb)
    || a.integrity
  end
  from public.assessments a where a.id = p_assessment;
$$;
revoke execute on function private.integrity_settings(uuid) from public, anon, authenticated;

-- Why an attempt was submitted automatically (null = time ran out, as before).
alter table public.assessment_attempts add column if not exists auto_reason text
  check (auto_reason in ('leave_limit'));

-- ---------------------------------------------------------------------------
-- Events.
create table public.attempt_events (
  id bigint generated always as identity primary key,
  attempt_id uuid not null references public.assessment_attempts (id) on delete cascade,
  client_id text check (char_length(client_id) <= 40),
  type text not null check (type in ('left', 'fullscreen_exit', 'copy_paste', 'resize', 'offline', 'rejoined')),
  started_at timestamptz not null,
  seconds integer not null default 0 check (seconds between 0 and 86400),
  counts boolean not null default false,
  detail text check (char_length(detail) <= 200),
  created_at timestamptz not null default now()
);
create index attempt_events_attempt_idx on public.attempt_events (attempt_id, started_at);
create unique index attempt_events_client_idx on public.attempt_events (attempt_id, client_id) where client_id is not null;
create index attempt_events_created_idx on public.attempt_events (created_at);
alter table public.attempt_events enable row level security;
create policy attempt_events_read on public.attempt_events for select to authenticated
  using (exists (select 1 from public.assessment_attempts t where t.id = attempt_id and private.can_manage_assessment(t.assessment_id)));
-- Explicit grants (production gives new tables none): read through RLS; writes only via save_progress.
revoke all on public.attempt_events from anon, authenticated;
grant select on public.attempt_events to authenticated;

-- Does an event count against the student? Leaving (3 s or more, while online), leaving full screen,
-- and copy/paste do. Short leaves, resizes, rejoins and network problems are shown but never count.
create or replace function private.event_counts(p_type text, p_seconds integer, p_offline boolean)
returns boolean language sql immutable set search_path = '' as $$
  select case
    when p_offline then false
    when p_type = 'left' then p_seconds >= 3
    when p_type in ('fullscreen_exit', 'copy_paste') then true
    else false end;
$$;
revoke execute on function private.event_counts(text, integer, boolean) from public, anon, authenticated;

-- Leaves that count towards the leave limit (copy/paste is a flag for the teacher, not a leave).
create or replace function private.attempt_leaves(p_attempt uuid)
returns integer language sql stable security definer set search_path = '' as $$
  select count(*)::integer from public.attempt_events e where e.attempt_id = p_attempt and e.counts and e.type in ('left', 'fullscreen_exit');
$$;
revoke execute on function private.attempt_leaves(uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- One call saves answers and events (the app's batched save). save_answers stays for older app versions.
create or replace function public.save_progress(p_attempt uuid, p_answers jsonb default '{}'::jsonb, p_events jsonb default '[]'::jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := private.require_user();
  v_t public.assessment_attempts;
  v_s jsonb;
  e jsonb;
  v_have integer;
  v_type text; v_at timestamptz; v_secs integer; v_off boolean;
  v_msg text;
  v_leaves integer := 0;
  v_flags integer := 0;
  v_submitted boolean := false;
begin
  select * into v_t from public.assessment_attempts where id = p_attempt;
  if not found or v_t.user_id <> v_uid then raise exception 'Attempt not found' using errcode = '42501'; end if;
  if p_events is not null and jsonb_typeof(p_events) <> 'array' then raise exception 'Invalid events' using errcode = '22023'; end if;
  if jsonb_array_length(coalesce(p_events, '[]'::jsonb)) > 50 then raise exception 'Too many events in one batch' using errcode = '22023'; end if;
  v_s := private.integrity_settings(v_t.assessment_id);

  -- Events first, so a network problem near the deadline is still recorded after the attempt closes.
  if v_s is not null and jsonb_array_length(coalesce(p_events, '[]'::jsonb)) > 0
     and (v_t.status = 'in_progress' or v_t.submitted_at > now() - interval '15 minutes') then
    select count(*) into v_have from public.attempt_events where attempt_id = p_attempt;
    for e in select value from jsonb_array_elements(p_events) loop
      exit when v_have >= 200;
      if jsonb_typeof(e) <> 'object' then continue; end if;
      v_type := e ->> 'type';
      if v_type is null or v_type not in ('left', 'fullscreen_exit', 'copy_paste', 'resize', 'offline', 'rejoined') then continue; end if;
      begin v_at := (e ->> 'at')::timestamptz; exception when others then v_at := null; end;
      v_at := least(greatest(coalesce(v_at, now()), v_t.started_at - interval '1 minute'), now());
      begin v_secs := round((e ->> 'seconds')::numeric)::integer; exception when others then v_secs := 0; end;
      v_secs := least(greatest(coalesce(v_secs, 0), 0), 86400);
      v_off := coalesce(e ->> 'offline', 'false') = 'true';
      insert into public.attempt_events (attempt_id, client_id, type, started_at, seconds, counts, detail)
      values (p_attempt, left(e ->> 'id', 40), v_type, v_at, v_secs, private.event_counts(v_type, v_secs, v_off),
              case when v_off and v_type <> 'offline' then 'While offline' else left(e ->> 'detail', 200) end)
      on conflict (attempt_id, client_id) where client_id is not null do nothing;
      if found then v_have := v_have + 1; end if;
    end loop;
  end if;

  -- Answers: same checks as before (own attempt, still open, server deadline).
  if p_answers is not null and p_answers <> '{}'::jsonb then
    begin
      perform public.save_answers(p_attempt, p_answers);
    exception when sqlstate 'P0001' then
      get stacked diagnostics v_msg = message_text;
    end;
  elsif v_t.status <> 'in_progress' then
    v_msg := 'This attempt has already been submitted';
  end if;

  if v_s is not null then
    v_leaves := private.attempt_leaves(p_attempt);
    select count(*) filter (where counts)::integer into v_flags from public.attempt_events where attempt_id = p_attempt;
    if v_msg is null and v_t.status = 'in_progress' and v_s ->> 'on_limit' = 'submit' and v_leaves > (v_s ->> 'leave_limit')::integer then
      perform private.finalize_attempt(p_attempt, true);
      update public.assessment_attempts set auto_reason = 'leave_limit' where id = p_attempt;
      v_submitted := true;
      v_msg := 'You left the quiz more times than allowed, so it was submitted automatically. Your teacher can see what happened.';
    end if;
  end if;

  return jsonb_build_object('saved_at', now(), 'leaves', v_leaves, 'flags', v_flags,
    'closed', v_msg is not null, 'submitted', v_submitted, 'message', v_msg);
end $$;
revoke execute on function public.save_progress(uuid, jsonb, jsonb) from public, anon;
grant execute on function public.save_progress(uuid, jsonb, jsonb) to authenticated;

-- ---------------------------------------------------------------------------
-- Starting an attempt: as in 1.7, plus a question pool drawn from the assessment's own questions.
create or replace function public.start_attempt(p_assessment uuid)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := private.require_user();
  v_a public.assessments;
  v_open public.assessment_attempts;
  v_g record;
  v_close timestamptz;
  v_count integer;
  v_order uuid[];
  v_pick uuid[];
  v_pool integer;
  v_id uuid;
begin
  select * into v_a from public.assessments where id = p_assessment;
  if not found or not private.can_take_assessment(p_assessment) then
    raise exception 'This assessment is not available to you' using errcode = '42501';
  end if;
  select * into v_open from public.assessment_attempts where assessment_id = p_assessment and user_id = v_uid and status = 'in_progress';
  if found then
    if v_open.deadline_at is not null and now() > v_open.deadline_at then
      perform private.finalize_attempt(v_open.id, true);
    else
      return v_open.id;
    end if;
  end if;
  select * into v_g from private.grant_summary(p_assessment, v_uid);
  v_close := case when v_a.closes_at is null then null else greatest(v_a.closes_at, coalesce(v_g.close_at, v_a.closes_at)) end;
  if v_a.opens_at is not null and now() < v_a.opens_at then raise exception 'This assessment has not opened yet' using errcode = 'P0001'; end if;
  if v_close is not null and now() >= v_close then raise exception 'This assessment has closed' using errcode = 'P0001'; end if;
  select count(*) into v_count from public.assessment_attempts where assessment_id = p_assessment and user_id = v_uid;
  if v_count >= v_a.max_attempts + v_g.extra then
    raise exception 'You have used all % attempt(s)', v_a.max_attempts + v_g.extra using errcode = 'P0001';
  end if;
  v_order := array(
    select aq.question_id from public.assessment_questions aq where aq.assessment_id = p_assessment
    order by case when v_a.shuffle_questions then random() else aq.position end, aq.position);
  if cardinality(v_order) = 0 then raise exception 'This assessment has no questions yet' using errcode = 'P0001'; end if;
  -- 1.8a: each student gets N random questions; the paper keeps the order chosen above. The maximum
  -- score is worked out from the attempt's own questions, so marks stay right.
  v_pool := (private.integrity_settings(p_assessment) ->> 'pool_size')::integer;
  if v_pool is not null and v_pool < cardinality(v_order) then
    v_pick := array(select x from unnest(v_order) x order by random() limit v_pool);
    v_order := array(select x from unnest(v_order) with ordinality u(x, n) where x = any (v_pick) order by n);
  end if;
  insert into public.assessment_attempts (assessment_id, user_id, attempt_no, question_order, deadline_at)
  values (p_assessment, v_uid, v_count + 1, v_order,
    case when v_a.duration_minutes is not null or v_close is not null then
      least(coalesce(now() + make_interval(mins => v_a.duration_minutes + coalesce(v_g.extra_minutes, 0)), 'infinity'::timestamptz), coalesce(v_close, 'infinity'::timestamptz))
    end)
  returning id into v_id;
  return v_id;
end $$;

-- ---------------------------------------------------------------------------
-- get_attempt: the student gets the settings and their own leave count; teachers get the timeline.
create or replace function public.get_attempt(p_attempt uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v jsonb; v_t public.assessment_attempts; v_s jsonb;
begin
  v := private.get_attempt_base(p_attempt);
  select * into v_t from public.assessment_attempts where id = p_attempt;
  v := jsonb_set(v, '{attempt}', (v -> 'attempt') || jsonb_build_object('not_counted', v_t.not_counted, 'void', v_t.status = 'void', 'auto_reason', v_t.auto_reason));
  if v_t.not_counted and (v ->> 'released')::boolean then
    v := jsonb_set(v, '{result}', coalesce(v_t.not_counted_result, '{}'::jsonb) || '{"not_counted": true}'::jsonb);
  end if;
  v_s := private.integrity_settings(v_t.assessment_id);
  if v_s is not null and v_t.user_id = (select auth.uid()) then
    v := v || jsonb_build_object('integrity', (v_s - 'pool_size') || jsonb_build_object('leaves', private.attempt_leaves(p_attempt)));
  end if;
  if coalesce((v ->> 'is_manager')::boolean, false) then
    v := v || jsonb_build_object('events', coalesce((
      select jsonb_agg(jsonb_build_object('type', e.type, 'at', e.started_at, 'seconds', e.seconds, 'counts', e.counts, 'detail', e.detail) order by e.started_at, e.id)
      from public.attempt_events e where e.attempt_id = p_attempt), '[]'::jsonb));
  end if;
  return v;
end $$;
revoke execute on function public.get_attempt(uuid) from public, anon;
grant execute on function public.get_attempt(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- Results & marking: as in 1.7, plus flags, leaves and minutes offline per attempt.
drop function if exists public.assessment_results_overview(uuid);
create function public.assessment_results_overview(p_assessment uuid)
returns table (attempt_id uuid, user_id uuid, learner_name text, attempt_no integer, status text, started_at timestamptz, submitted_at timestamptz,
               score numeric, max_score numeric, percentage numeric, passed boolean, pending_manual boolean, not_counted boolean, allowed_attempts integer,
               flags integer, leaves integer, offline_minutes integer, auto_reason text)
language plpgsql stable security definer set search_path = '' as $$
declare v_a public.assessments;
begin
  perform private.require_user();
  if not private.can_manage_assessment(p_assessment) then raise exception 'Not allowed' using errcode = '42501'; end if;
  select * into v_a from public.assessments where id = p_assessment;
  return query
    select t.id, t.user_id, private.display_name(t.user_id), t.attempt_no, t.status, t.started_at, t.submitted_at,
      coalesce(r.score, (t.not_counted_result ->> 'score')::numeric), coalesce(r.max_score, (t.not_counted_result ->> 'max_score')::numeric),
      coalesce(r.percentage, (t.not_counted_result ->> 'percentage')::numeric), coalesce(r.passed, (t.not_counted_result ->> 'passed')::boolean),
      coalesce(r.pending_manual, (t.not_counted_result ->> 'pending_manual')::boolean), t.not_counted,
      v_a.max_attempts + (select s.extra from private.grant_summary(p_assessment, t.user_id) s),
      coalesce(ev.flags, 0), coalesce(ev.leaves, 0), coalesce(ev.offline_minutes, 0), t.auto_reason
    from public.assessment_attempts t left join public.assessment_results r on r.attempt_id = t.id
    left join lateral (
      select (count(*) filter (where e.counts))::integer as flags,
             (count(*) filter (where e.counts and e.type in ('left', 'fullscreen_exit')))::integer as leaves,
             ceil(coalesce(sum(e.seconds) filter (where e.type = 'offline'), 0) / 60.0)::integer as offline_minutes
      from public.attempt_events e where e.attempt_id = t.id) ev on true
    where t.assessment_id = p_assessment
    union all
    select null, au.user_id, private.display_name(au.user_id), 0, 'not_started', null, null, null, null, null, null, null, false,
      v_a.max_attempts + (select s.extra from private.grant_summary(p_assessment, au.user_id) s), 0, 0, 0, null
    from private.audience(v_a.course_id, v_a.class_id) au
    where not exists (select 1 from public.assessment_attempts t where t.assessment_id = p_assessment and t.user_id = au.user_id)
      and au.user_id <> v_a.created_by
    order by 7 desc nulls first, 3;
end $$;
revoke execute on function public.assessment_results_overview(uuid) from public, anon;
grant execute on function public.assessment_results_overview(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- Delete events after 90 days.
create or replace function private.cleanup_attempt_events()
returns integer language sql security definer set search_path = '' as $$
  with d as (delete from public.attempt_events where created_at < now() - interval '90 days' returning 1)
  select count(*)::integer from d;
$$;
revoke execute on function private.cleanup_attempt_events() from public, anon, authenticated;
do $$ begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.unschedule(jobid) from cron.job where jobname = 'pje-attempt-events-cleanup';
    perform cron.schedule('pje-attempt-events-cleanup', '41 2 * * *', 'select private.cleanup_attempt_events()');
  end if;
exception when others then raise notice 'cleanup not scheduled: %', sqlerrm;
end $$;
