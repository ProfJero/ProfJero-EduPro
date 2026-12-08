-- Phase 1.8c · Live monitor and teacher alerts.
-- * Live monitor, behind features.live_monitor (off by default): live_monitor(assessment) gives the
--   assessment's teachers and admins one row per student: status, progress, flags, offline time, last
--   contact and time left. The page asks every 20 seconds (limits.live_monitor.interval_seconds) only while
--   it is open and visible, and pauses after 60 minutes without a tap. Calls closer than 15 seconds apart
--   from the same teacher for the same assessment are not run. No answers are shown, only progress.
-- * Alerts (limits.integrity_alerts, off until the admin switches it on; only while features.quiz_integrity
--   is on): when a student goes over the leave limit, and when a quiz is submitted automatically, the
--   assessment's creator and the class's teachers (or the course's instructors) get an in-app notification,
--   which also goes to their phones as before. At most one per student per assessment every 10 minutes
--   (an automatic submission is always sent). The teacher can untick "Alert me" on an assessment.
-- * Students' phones send nothing new: last contact is taken from the saves they already make.

insert into public.platform_settings (key, value, is_public, description)
values ('features.live_monitor', 'false'::jsonb, true, 'Phase 1.8c · Live monitor: each student''s progress, flags and connection while a quiz runs (teachers only, while the page is open)')
on conflict (key) do nothing;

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
    "error_reports":{"enabled": true,  "per_device_hour": 5, "keep_days": 14},
    "question_import": {"enabled": true, "max_rows": 200},
    "live_monitor": {"enabled": true, "interval_seconds": 20, "pause_minutes": 60},
    "integrity_alerts": {"enabled": false, "minutes_between": 10}
  }'::jsonb;
$$;
insert into public.platform_settings (key, value, is_public, description)
values ('limits.live_monitor', '{}'::jsonb, true, 'Usage limits & switch (empty = defaults)'),
       ('limits.integrity_alerts', '{}'::jsonb, true, 'Usage limits & switch (empty = defaults)')
on conflict (key) do nothing;

-- ---------------------------------------------------------------------------
alter table public.assessments add column if not exists alert_teachers boolean not null default true;
alter table public.assessment_attempts add column if not exists last_seen_at timestamptz;
alter table public.assessment_attempts add column if not exists alerted_at timestamptz;

-- When each teacher last ran the monitor for an assessment (the 15-second floor). Private schema: not
-- reachable through the API at all; RLS on and no policies as well.
create table if not exists private.monitor_calls (
  user_id uuid not null references auth.users (id) on delete cascade,
  assessment_id uuid not null references public.assessments (id) on delete cascade,
  called_at timestamptz not null default now(),
  primary key (user_id, assessment_id)
);
alter table private.monitor_calls enable row level security;
revoke all on private.monitor_calls from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Who teaches this assessment: its creator and the class's teachers (or the course's instructors).
create or replace function private.assessment_teachers(p_assessment uuid)
returns table (user_id uuid) language sql stable security definer set search_path = '' as $$
  select a.created_by from public.assessments a where a.id = p_assessment and a.created_by is not null
  union
  select ct.user_id from public.assessments a join public.class_teachers ct on ct.class_id = a.class_id where a.id = p_assessment
  union
  select ci.user_id from public.assessments a join public.course_instructors ci on ci.course_id = a.course_id where a.id = p_assessment;
$$;
revoke execute on function private.assessment_teachers(uuid) from public, anon, authenticated;

-- Tell the teachers. p_reason: 'over_limit' or 'auto_submit'.
create or replace function private.integrity_alert(p_attempt uuid, p_reason text)
returns boolean language plpgsql security definer set search_path = '' as $$
declare
  v_t public.assessment_attempts;
  v_a public.assessments;
  v_s jsonb;
  v_leaves integer;
  v_q smallint;
  v_name text;
  v_title text;
  v_body text;
  v_gap numeric;
begin
  if not private.feature_enabled('quiz_integrity') or not private.feature_on('integrity_alerts') then return false; end if;
  select * into v_t from public.assessment_attempts where id = p_attempt for update;
  select * into v_a from public.assessments where id = v_t.assessment_id;
  if not found or not v_a.alert_teachers then return false; end if;
  v_s := private.attempt_integrity(p_attempt);
  if v_s is null then return false; end if;
  v_gap := coalesce(private.limit_value('integrity_alerts', 'minutes_between'), 10);
  if p_reason = 'over_limit' and v_t.alerted_at is not null and v_t.alerted_at > now() - make_interval(mins => v_gap::integer) then
    return false;
  end if;
  v_leaves := private.attempt_leaves(p_attempt);
  select e.question_no into v_q from public.attempt_events e where e.attempt_id = p_attempt and e.counts order by e.started_at desc, e.id desc limit 1;
  v_name := private.display_name(v_t.user_id);
  if p_reason = 'auto_submit' then
    v_title := format('%s''s quiz was submitted automatically', v_name);
    v_body := format('%s left the quiz %s times (limit %s) — %s.', v_name, v_leaves, v_s ->> 'leave_limit', v_a.title);
  else
    v_title := format('%s left the quiz %s times (limit %s)', v_name, v_leaves, v_s ->> 'leave_limit');
    v_body := format('%s%s. Flags are evidence for you to judge, not proof.', v_a.title, case when v_q is not null then format(', on question %s', v_q) else '' end);
  end if;
  perform private.notify(x.user_id, 'integrity_alert', v_title, v_body,
    format('/teach/assessments/%s?tab=live', v_a.id),
    jsonb_build_object('assessment_id', v_a.id, 'attempt_id', p_attempt, 'reason', p_reason))
  from private.assessment_teachers(v_a.id) x where x.user_id <> v_t.user_id;
  update public.assessment_attempts set alerted_at = now() where id = p_attempt;
  return true;
end $$;
revoke execute on function private.integrity_alert(uuid, text) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- save_progress: as before (kept as private.save_progress_base), plus last contact and alerts.
alter function public.save_progress(uuid, jsonb, jsonb) rename to save_progress_base;
alter function public.save_progress_base(uuid, jsonb, jsonb) set schema private;
revoke execute on function private.save_progress_base(uuid, jsonb, jsonb) from public, anon, authenticated;

create function public.save_progress(p_attempt uuid, p_answers jsonb default '{}'::jsonb, p_events jsonb default '[]'::jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := private.require_user();
  v_t public.assessment_attempts;
  v_s jsonb;
  v_before integer := 0;
  v_after integer;
  v jsonb;
begin
  select * into v_t from public.assessment_attempts where id = p_attempt;
  if not found or v_t.user_id <> v_uid then raise exception 'Attempt not found' using errcode = '42501'; end if;
  v_s := private.attempt_integrity(p_attempt);
  if v_s is not null then v_before := private.attempt_leaves(p_attempt); end if;
  v := private.save_progress_base(p_attempt, p_answers, p_events);
  if v_t.status = 'in_progress' then
    update public.assessment_attempts set last_seen_at = now() where id = p_attempt;
  end if;
  if v_s is not null then
    v_after := coalesce((v ->> 'leaves')::integer, v_before);
    if coalesce((v ->> 'submitted')::boolean, false) then
      perform private.integrity_alert(p_attempt, 'auto_submit');
    elsif v_after > v_before and v_after > (v_s ->> 'leave_limit')::integer then
      perform private.integrity_alert(p_attempt, 'over_limit');
    end if;
  end if;
  return v;
end $$;
revoke execute on function public.save_progress(uuid, jsonb, jsonb) from public, anon;
grant execute on function public.save_progress(uuid, jsonb, jsonb) to authenticated;

-- ---------------------------------------------------------------------------
-- The live monitor: one row per student in the class (their latest attempt), no answers.
create or replace function public.live_monitor(p_assessment uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := private.require_user();
  v_a public.assessments;
  v_last timestamptz;
  v_interval integer := greatest(coalesce(private.limit_value('live_monitor', 'interval_seconds'), 20), 15)::integer;
  v_rows jsonb;
begin
  if not (private.feature_enabled('live_monitor') or private.is_platform_admin()) then
    raise exception 'The live monitor is not switched on' using errcode = '42501';
  end if;
  if not private.feature_on('live_monitor') then raise exception 'The live monitor is switched off for now' using errcode = 'P0001'; end if;
  select * into v_a from public.assessments where id = p_assessment;
  if not found or not private.can_manage_assessment(p_assessment) then raise exception 'Not allowed' using errcode = '42501'; end if;

  -- At most one call every 15 seconds per teacher per assessment (the page asks every 20).
  select called_at into v_last from private.monitor_calls where user_id = v_uid and assessment_id = p_assessment;
  if v_last is not null and v_last > now() - interval '15 seconds' then
    return jsonb_build_object('too_soon', true, 'retry_in', ceil(extract(epoch from v_last + interval '15 seconds' - now())), 'interval_seconds', v_interval);
  end if;
  insert into private.monitor_calls (user_id, assessment_id, called_at) values (v_uid, p_assessment, now())
  on conflict (user_id, assessment_id) do update set called_at = excluded.called_at;

  with students as (
    select au.user_id from private.audience(v_a.course_id, v_a.class_id) au where au.user_id is distinct from v_a.created_by
    union
    select t.user_id from public.assessment_attempts t where t.assessment_id = p_assessment
  ), latest as (
    select distinct on (t.user_id) t.* from public.assessment_attempts t
    where t.assessment_id = p_assessment and t.status <> 'void'
    order by t.user_id, t.started_at desc
  )
  select coalesce(jsonb_agg(jsonb_build_object(
      'user_id', s.user_id,
      'name', private.display_name(s.user_id),
      'attempt_id', l.id,
      'attempt_no', l.attempt_no,
      'status', coalesce(l.status, 'not_started'),
      'auto_reason', l.auto_reason,
      'one_at_a_time', coalesce(l.integrity ->> 'delivery', 'all_at_once') = 'one_at_a_time',
      'current', l.current_q,
      'answered', (select count(*) from public.attempt_answers aa where aa.attempt_id = l.id and aa.response is not null and aa.response <> '{}'::jsonb),
      'total', cardinality(l.question_order),
      'flags', (select count(*) from public.attempt_events e where e.attempt_id = l.id and e.counts),
      'leaves', case when l.id is not null then private.attempt_leaves(l.id) end,
      'leave_limit', (l.integrity ->> 'leave_limit')::integer,
      'offline_seconds', (select coalesce(sum(e.seconds), 0) from public.attempt_events e where e.attempt_id = l.id and e.type = 'offline'),
      'started_at', l.started_at,
      'submitted_at', l.submitted_at,
      'last_contact', greatest(l.started_at, l.last_seen_at, l.last_answer_at),
      'deadline_at', l.deadline_at
    ) order by private.display_name(s.user_id)), '[]'::jsonb)
  into v_rows
  from students s left join latest l on l.user_id = s.user_id;

  return jsonb_build_object('server_now', now(), 'interval_seconds', v_interval,
    'pause_minutes', coalesce(private.limit_value('live_monitor', 'pause_minutes'), 60), 'rows', v_rows);
end $$;
revoke execute on function public.live_monitor(uuid) from public, anon;
grant execute on function public.live_monitor(uuid) to authenticated;

-- Duplicate keeps "Alert me".
create or replace function public.duplicate_assessment(p_assessment uuid, p_course uuid default null, p_class uuid default null, p_title text default null)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := private.require_user();
  v_a public.assessments;
  v_title text := nullif(btrim(left(coalesce(p_title, ''), 160)), '');
  v_new uuid;
begin
  if not (private.feature_enabled('teacher_tools') or private.is_platform_admin()) then
    raise exception 'Duplicating is not switched on yet' using errcode = '42501';
  end if;
  if not private.can_manage_assessment(p_assessment) then raise exception 'Not allowed' using errcode = '42501'; end if;
  if (p_course is null) = (p_class is null) then raise exception 'Choose one course or class' using errcode = '22023'; end if;
  if not ((p_course is not null and private.can_manage_course(p_course)) or (p_class is not null and private.can_manage_class(p_class))) then
    raise exception 'You cannot add assessments to that course or class' using errcode = '42501';
  end if;
  select * into v_a from public.assessments where id = p_assessment;
  if v_title is null then v_title := left(v_a.title, 153) || ' (copy)'; end if;
  if char_length(v_title) < 2 then raise exception 'The title is too short' using errcode = '22023'; end if;

  insert into public.assessments (title, instructions, kind, course_id, class_id, opens_at, closes_at, duration_minutes, pass_mark_pct,
    max_attempts, shuffle_questions, shuffle_options, results_visibility, show_correct_answers, results_released, status, created_by, weight, integrity,
    questions_per_page, alert_teachers)
  values (v_title, v_a.instructions, v_a.kind, p_course, p_class, null, null, v_a.duration_minutes, v_a.pass_mark_pct,
    v_a.max_attempts, v_a.shuffle_questions, v_a.shuffle_options, v_a.results_visibility, v_a.show_correct_answers, false, 'draft', v_uid, v_a.weight, v_a.integrity,
    v_a.questions_per_page, v_a.alert_teachers)
  returning id into v_new;

  insert into public.assessment_questions (assessment_id, question_id, position, marks_override)
  select v_new, q.question_id, q.position, q.marks_override from public.assessment_questions q where q.assessment_id = p_assessment;
  return v_new;
end $$;
revoke execute on function public.duplicate_assessment(uuid, uuid, uuid, text) from public, anon;
grant execute on function public.duplicate_assessment(uuid, uuid, uuid, text) to authenticated;
