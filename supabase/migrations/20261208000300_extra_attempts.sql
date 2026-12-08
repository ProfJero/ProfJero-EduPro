-- 1.7 Extra attempts for individual students (behind features.extra_attempts, off by default).
-- * attempt_grants: who gave which student how many extra attempts, a new deadline and extra time, and why.
--   Rows are permanent (the log). Created only through grant_attempts(); learners read only their own.
-- * Allowed attempts = assessment.max_attempts + the student's grants, checked in start_attempt().
-- * "Don't count the broken attempt": the attempt and its answers stay, marked not_counted, with a copy of
--   its score; its row leaves assessment_results so every existing score, best-attempt and average reader
--   ignores it without change.
-- * close_attempt(): a teacher submits a stuck "In progress" attempt with its saved answers, or voids it.

insert into public.platform_settings (key, value, is_public, description)
values ('features.extra_attempts', 'false'::jsonb, true, 'Phase 1.7 · Extra attempts: teachers give a student another attempt, a new deadline or extra time, with a reason')
on conflict (key) do nothing;

-- Attempts: a "void" status and the not-counted record.
alter table public.assessment_attempts drop constraint if exists assessment_attempts_status_check;
alter table public.assessment_attempts add constraint assessment_attempts_status_check check (status in ('in_progress', 'submitted', 'graded', 'void'));
alter table public.assessment_attempts
  add column if not exists not_counted boolean not null default false,
  add column if not exists not_counted_result jsonb,
  add column if not exists closed_by uuid references auth.users (id) on delete set null;

create table public.attempt_grants (
  id uuid primary key default gen_random_uuid(),
  assessment_id uuid not null references public.assessments (id) on delete cascade,
  learner_id uuid not null references auth.users (id) on delete cascade,
  extra_attempts smallint not null default 1 check (extra_attempts between 1 and 3),
  new_close_at timestamptz,
  extra_minutes smallint check (extra_minutes is null or extra_minutes between 1 and 240),
  reason text not null check (char_length(btrim(reason)) between 3 and 200),
  excluded_attempt_id uuid references public.assessment_attempts (id) on delete set null,
  granted_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now()
);
create index attempt_grants_assessment_idx on public.attempt_grants (assessment_id, learner_id);
create index attempt_grants_learner_idx on public.attempt_grants (learner_id);
alter table public.attempt_grants enable row level security;
-- Read: the student it is for, or anyone who manages the assessment (its teachers, admins). No write policies:
-- grants are created only by grant_attempts() and never edited or deleted.
create policy attempt_grants_read on public.attempt_grants for select to authenticated
  using (learner_id = (select auth.uid()) or private.can_manage_assessment(assessment_id));
revoke insert, update, delete on public.attempt_grants from anon, authenticated;

-- A student's extra allowance on one assessment.
create or replace function private.grant_summary(p_assessment uuid, p_user uuid)
returns table (extra integer, close_at timestamptz, extra_minutes integer)
language sql stable security definer set search_path = '' as $$
  select coalesce(sum(g.extra_attempts), 0)::integer, max(g.new_close_at),
    (select g2.extra_minutes from public.attempt_grants g2 where g2.assessment_id = p_assessment and g2.learner_id = p_user and g2.extra_minutes is not null
     order by g2.created_at desc limit 1)::integer
  from public.attempt_grants g where g.assessment_id = p_assessment and g.learner_id = p_user;
$$;
revoke execute on function private.grant_summary(uuid, uuid) from public, anon;

-- Starting an attempt: allowed attempts, deadline and time limit include the student's grants.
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
  -- A grant's new deadline only matters when the assessment has a closing time.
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
  insert into public.assessment_attempts (assessment_id, user_id, attempt_no, question_order, deadline_at)
  values (p_assessment, v_uid, v_count + 1, v_order,
    case when v_a.duration_minutes is not null or v_close is not null then
      least(coalesce(now() + make_interval(mins => v_a.duration_minutes + coalesce(v_g.extra_minutes, 0)), 'infinity'::timestamptz), coalesce(v_close, 'infinity'::timestamptz))
    end)
  returning id into v_id;
  return v_id;
end $$;

-- Results are never (re)created for a void or not-counted attempt, e.g. if a teacher marks one of its answers later.
create or replace function private.refresh_result(p_attempt uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_t public.assessment_attempts;
  v_a public.assessments;
  v_max numeric;
  v_score numeric;
  v_pending boolean;
  v_pct numeric;
  v_course uuid;
begin
  select * into v_t from public.assessment_attempts where id = p_attempt;
  if v_t.status = 'void' or v_t.not_counted then return; end if;
  select * into v_a from public.assessments where id = v_t.assessment_id;
  select coalesce(sum(coalesce(aq.marks_override, q.marks)), 0) into v_max
    from unnest(v_t.question_order) qid join public.assessment_questions aq on aq.question_id = qid and aq.assessment_id = v_a.id
    join public.questions q on q.id = qid;
  select coalesce(sum(awarded_marks), 0), coalesce(bool_or(needs_manual and awarded_marks is null), false)
    into v_score, v_pending from public.attempt_answers where attempt_id = p_attempt;
  v_pct := case when v_max = 0 then 0 else round(100 * v_score / v_max, 2) end;
  insert into public.assessment_results (attempt_id, assessment_id, user_id, score, max_score, percentage, passed, pending_manual, graded_at)
  values (p_attempt, v_a.id, v_t.user_id, v_score, v_max, v_pct, (not v_pending and v_pct >= v_a.pass_mark_pct), v_pending, now())
  on conflict (attempt_id) do update set score = excluded.score, max_score = excluded.max_score, percentage = excluded.percentage,
    passed = excluded.passed, pending_manual = excluded.pending_manual, graded_at = now();
  update public.assessment_attempts set status = case when v_pending then 'submitted' else 'graded' end where id = p_attempt;
  v_course := v_a.course_id;
  if v_course is not null and not v_pending then
    perform private.recompute_course_progress(v_t.user_id, v_course);
  end if;
end $$;

-- Mark a finished attempt "not counted" (or void a stuck one). Its answers stay for the record.
create or replace function private.exclude_attempt(p_attempt uuid, p_by uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare v_t public.assessment_attempts; v_course uuid;
begin
  select * into v_t from public.assessment_attempts where id = p_attempt for update;
  if not found or v_t.not_counted or v_t.status = 'void' then return; end if;
  if v_t.status = 'in_progress' then
    update public.assessment_attempts set status = 'void', submitted_at = now(), closed_by = p_by where id = p_attempt;
    return;
  end if;
  update public.assessment_attempts set not_counted = true, not_counted_result = (
      select jsonb_build_object('score', r.score, 'max_score', r.max_score, 'percentage', r.percentage, 'passed', r.passed, 'pending_manual', r.pending_manual)
      from public.assessment_results r where r.attempt_id = p_attempt)
  where id = p_attempt;
  delete from public.assessment_results where attempt_id = p_attempt;
  select course_id into v_course from public.assessments where id = v_t.assessment_id;
  if v_course is not null then perform private.recompute_course_progress(v_t.user_id, v_course); end if;
end $$;
revoke execute on function private.exclude_attempt(uuid, uuid) from public, anon, authenticated;

-- Give one or more students extra attempts. Returns how many students received a grant.
create or replace function public.grant_attempts(p_assessment uuid, p_learners uuid[], p_reason text, p_extra integer default 1,
  p_new_close_at timestamptz default null, p_extra_minutes integer default null, p_dont_count boolean default false, p_attempt uuid default null)
returns integer language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := private.require_user();
  v_a public.assessments;
  v_learner uuid;
  v_target uuid;
  v_open public.assessment_attempts;
  v_n integer := 0;
  v_body text;
begin
  if not (private.feature_enabled('extra_attempts') or private.is_platform_admin()) then
    raise exception 'Extra attempts are switched off' using errcode = 'P0001';
  end if;
  select * into v_a from public.assessments where id = p_assessment;
  if not found or not private.can_manage_assessment(p_assessment) then raise exception 'Not allowed' using errcode = '42501'; end if;
  if p_learners is null or cardinality(p_learners) = 0 then raise exception 'Choose at least one student' using errcode = '22023'; end if;
  if cardinality(p_learners) > 200 then raise exception 'At most 200 students at a time' using errcode = '22023'; end if;
  if p_extra is null or p_extra not between 1 and 3 then raise exception 'Extra attempts must be 1, 2 or 3' using errcode = '22023'; end if;
  if char_length(btrim(coalesce(p_reason, ''))) not between 3 and 200 then raise exception 'Give a reason (3 to 200 characters)' using errcode = '22023'; end if;
  if p_new_close_at is not null and p_new_close_at <= now() then raise exception 'The new deadline must be in the future' using errcode = '22023'; end if;
  if p_extra_minutes is not null and p_extra_minutes not between 1 and 240 then raise exception 'Extra time must be 1 to 240 minutes' using errcode = '22023'; end if;
  if p_attempt is not null and cardinality(p_learners) <> 1 then raise exception 'Choose one student to pick a specific attempt' using errcode = '22023'; end if;

  foreach v_learner in array (select array_agg(distinct x) from unnest(p_learners) x) loop
    if not exists (select 1 from private.audience(v_a.course_id, v_a.class_id) au where au.user_id = v_learner)
       and not exists (select 1 from public.assessment_attempts t where t.assessment_id = p_assessment and t.user_id = v_learner) then
      raise exception 'One of the students is not in this class or course' using errcode = '22023';
    end if;
    if (select coalesce(sum(g.extra_attempts), 0) from public.attempt_grants g where g.assessment_id = p_assessment and g.learner_id = v_learner) + p_extra > 10 then
      raise exception '% already has the most extra attempts allowed (10)', private.display_name(v_learner) using errcode = 'P0001';
    end if;
    v_target := null;
    if p_dont_count then
      if p_attempt is not null then
        select t.id into v_target from public.assessment_attempts t where t.id = p_attempt and t.assessment_id = p_assessment and t.user_id = v_learner;
        if v_target is null then raise exception 'That attempt does not belong to this student' using errcode = '22023'; end if;
      else -- the student's most recent attempt
        select t.id into v_target from public.assessment_attempts t where t.assessment_id = p_assessment and t.user_id = v_learner
          and t.status <> 'void' and not t.not_counted order by t.attempt_no desc limit 1;
      end if;
      if v_target is not null then perform private.exclude_attempt(v_target, v_uid); end if;
    end if;
    -- Extra time also helps an attempt that is still running (for example, the connection dropped mid-exam).
    if p_extra_minutes is not null then
      update public.assessment_attempts set deadline_at = deadline_at + make_interval(mins => p_extra_minutes)
      where assessment_id = p_assessment and user_id = v_learner and status = 'in_progress' and deadline_at is not null;
    end if;
    insert into public.attempt_grants (assessment_id, learner_id, extra_attempts, new_close_at, extra_minutes, reason, excluded_attempt_id, granted_by)
    values (p_assessment, v_learner, p_extra, p_new_close_at, p_extra_minutes, btrim(p_reason), v_target, v_uid);
    v_body := case when p_extra = 1 then '1 extra attempt' else p_extra || ' extra attempts' end
      || case when p_new_close_at is not null then ' · new deadline ' || to_char(p_new_close_at at time zone 'Africa/Accra', 'FMDD Mon, HH24:MI') else '' end
      || case when p_extra_minutes is not null then ' · ' || p_extra_minutes || ' min extra time' else '' end;
    perform private.notify(v_learner, 'attempt_granted', 'Your teacher gave you another attempt at ' || v_a.title, v_body,
      '/learn/assessments/' || p_assessment, jsonb_build_object('assessment_id', p_assessment));
    v_n := v_n + 1;
  end loop;
  return v_n;
end $$;
revoke execute on function public.grant_attempts(uuid, uuid[], text, integer, timestamptz, integer, boolean, uuid) from public, anon;
grant execute on function public.grant_attempts(uuid, uuid[], text, integer, timestamptz, integer, boolean, uuid) to authenticated;

-- Close a stuck "In progress" attempt: 'submit' marks it with the answers saved so far; 'void' closes it with no score.
create or replace function public.close_attempt(p_attempt uuid, p_action text)
returns text language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := private.require_user(); v_t public.assessment_attempts;
begin
  if not (private.feature_enabled('extra_attempts') or private.is_platform_admin()) then
    raise exception 'Extra attempts are switched off' using errcode = 'P0001';
  end if;
  select * into v_t from public.assessment_attempts where id = p_attempt;
  if not found or not private.can_manage_assessment(v_t.assessment_id) then raise exception 'Not allowed' using errcode = '42501'; end if;
  if v_t.status <> 'in_progress' then raise exception 'This attempt is already closed' using errcode = 'P0001'; end if;
  if p_action = 'submit' then
    perform private.finalize_attempt(p_attempt, true);
    update public.assessment_attempts set closed_by = v_uid where id = p_attempt;
  elsif p_action = 'void' then
    update public.assessment_attempts set status = 'void', submitted_at = now(), closed_by = v_uid where id = p_attempt;
  else
    raise exception 'Choose submit or void' using errcode = '22023';
  end if;
  return (select status from public.assessment_attempts where id = p_attempt);
end $$;
revoke execute on function public.close_attempt(uuid, text) from public, anon;
grant execute on function public.close_attempt(uuid, text) to authenticated;

-- The grant log for an assessment (teachers and admins of that assessment).
create or replace function public.assessment_grants(p_assessment uuid)
returns table (id uuid, learner_id uuid, learner_name text, extra_attempts integer, new_close_at timestamptz, extra_minutes integer,
               reason text, excluded_attempt_no integer, granted_by_name text, created_at timestamptz)
language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.require_user();
  if not private.can_manage_assessment(p_assessment) then raise exception 'Not allowed' using errcode = '42501'; end if;
  return query
    select g.id, g.learner_id, private.display_name(g.learner_id), g.extra_attempts::integer, g.new_close_at, g.extra_minutes::integer,
      g.reason, t.attempt_no, coalesce(private.display_name(g.granted_by), 'Former staff'), g.created_at
    from public.attempt_grants g left join public.assessment_attempts t on t.id = g.excluded_attempt_id
    where g.assessment_id = p_assessment order by g.created_at desc;
end $$;
revoke execute on function public.assessment_grants(uuid) from public, anon;
grant execute on function public.assessment_grants(uuid) to authenticated;

-- Results & marking: every attempt plus students who haven't started, with not-counted scores and allowances.
drop function if exists public.assessment_results_overview(uuid);
create function public.assessment_results_overview(p_assessment uuid)
returns table (attempt_id uuid, user_id uuid, learner_name text, attempt_no integer, status text, started_at timestamptz, submitted_at timestamptz,
               score numeric, max_score numeric, percentage numeric, passed boolean, pending_manual boolean, not_counted boolean, allowed_attempts integer)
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
      v_a.max_attempts + (select s.extra from private.grant_summary(p_assessment, t.user_id) s)
    from public.assessment_attempts t left join public.assessment_results r on r.attempt_id = t.id
    where t.assessment_id = p_assessment
    union all
    select null, au.user_id, private.display_name(au.user_id), 0, 'not_started', null, null, null, null, null, null, null, false,
      v_a.max_attempts + (select s.extra from private.grant_summary(p_assessment, au.user_id) s)
    from private.audience(v_a.course_id, v_a.class_id) au
    where not exists (select 1 from public.assessment_attempts t where t.assessment_id = p_assessment and t.user_id = au.user_id)
      and au.user_id <> v_a.created_by
    order by 7 desc nulls first, 3;
end $$;
revoke execute on function public.assessment_results_overview(uuid) from public, anon;
grant execute on function public.assessment_results_overview(uuid) to authenticated;

-- get_attempt: the original is kept as private.get_attempt_base; this wrapper adds the not-counted / void details.
alter function public.get_attempt(uuid) rename to get_attempt_base;
alter function public.get_attempt_base(uuid) set schema private;
revoke execute on function private.get_attempt_base(uuid) from public, anon, authenticated;
create function public.get_attempt(p_attempt uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v jsonb; v_t public.assessment_attempts;
begin
  v := private.get_attempt_base(p_attempt);
  select * into v_t from public.assessment_attempts where id = p_attempt;
  v := jsonb_set(v, '{attempt}', (v -> 'attempt') || jsonb_build_object('not_counted', v_t.not_counted, 'void', v_t.status = 'void'));
  if v_t.not_counted and (v ->> 'released')::boolean then
    v := jsonb_set(v, '{result}', coalesce(v_t.not_counted_result, '{}'::jsonb) || '{"not_counted": true}'::jsonb);
  end if;
  return v;
end $$;
revoke execute on function public.get_attempt(uuid) from public, anon;
grant execute on function public.get_attempt(uuid) to authenticated;

-- learner_work (one request on the learner's assessments pages) now carries each student's own grants.
create or replace function public.learner_work()
returns jsonb language sql stable security invoker set search_path = '' as $$
  with me as (select (select auth.uid()) as uid),
  subs as (
    select s.*, to_jsonb(g) as grade
    from public.assignment_submissions s
    left join lateral (select g.submission_id, g.score, g.feedback, g.rubric_scores, g.graded_at from public.submission_grades g where g.submission_id = s.id limit 1) g on true
    where s.user_id = (select uid from me)
  ),
  res as (select r.* from public.assessment_results r where r.user_id = (select uid from me)),
  att as (select t.id, t.assessment_id, t.status, t.attempt_no, t.started_at, t.submitted_at, t.deadline_at, t.not_counted from public.assessment_attempts t where t.user_id = (select uid from me)),
  gr as (select g.assessment_id, sum(g.extra_attempts)::integer as extra, max(g.new_close_at) as close_at,
           (array_agg(g.extra_minutes order by g.created_at desc) filter (where g.extra_minutes is not null))[1] as extra_minutes,
           (array_agg(g.reason order by g.created_at desc))[1] as reason
         from public.attempt_grants g where g.learner_id = (select uid from me) group by g.assessment_id)
  select jsonb_build_object(
    'assignments', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', a.id, 'title', a.title, 'instructions', a.instructions, 'due_at', a.due_at, 'allow_late', a.allow_late, 'max_marks', a.max_marks,
        'submission_types', a.submission_types, 'attachments', a.attachments, 'status', a.status, 'course_id', a.course_id, 'class_id', a.class_id,
        'created_by', a.created_by, 'created_at', a.created_at,
        'course', (select jsonb_build_object('title', c.title) from public.courses c where c.id = a.course_id),
        'cls', (select jsonb_build_object('name', k.name) from public.school_classes k where k.id = a.class_id),
        'submission', (select jsonb_build_object('id', s.id, 'assignment_id', s.assignment_id, 'status', s.status, 'text_response', s.text_response, 'link_url', s.link_url,
          'submitted_at', s.submitted_at, 'is_late', s.is_late, 'revision', s.revision, 'updated_at', s.updated_at) from subs s where s.assignment_id = a.id limit 1),
        'grade', (select case when s.grade ? 'score' then s.grade end from subs s where s.assignment_id = a.id limit 1)
      ) order by a.due_at asc nulls last)
      from public.assignments a where a.status = 'published' and a.created_by <> (select uid from me)), '[]'::jsonb),
    'assessments', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', x.id, 'title', x.title, 'instructions', x.instructions, 'kind', x.kind, 'course_id', x.course_id, 'class_id', x.class_id, 'opens_at', x.opens_at,
        'closes_at', x.closes_at, 'duration_minutes', x.duration_minutes, 'pass_mark_pct', x.pass_mark_pct, 'max_attempts', x.max_attempts,
        'results_visibility', x.results_visibility, 'status', x.status, 'created_by', x.created_by,
        'course', (select jsonb_build_object('title', c.title) from public.courses c where c.id = x.course_id),
        'cls', (select jsonb_build_object('name', k.name) from public.school_classes k where k.id = x.class_id),
        'attempts', coalesce((select jsonb_agg(to_jsonb(t) order by t.started_at desc) from att t where t.assessment_id = x.id), '[]'::jsonb),
        'open', (select to_jsonb(t) from att t where t.assessment_id = x.id and t.status = 'in_progress' limit 1),
        'best', (select jsonb_build_object('attempt_id', r.attempt_id, 'assessment_id', r.assessment_id, 'score', r.score, 'max_score', r.max_score,
          'percentage', r.percentage, 'passed', r.passed, 'pending_manual', r.pending_manual) from res r where r.assessment_id = x.id order by r.percentage desc nulls last limit 1),
        'grant', (select jsonb_build_object('extra_attempts', g.extra, 'close_at', g.close_at, 'extra_minutes', g.extra_minutes, 'reason', g.reason) from gr g where g.assessment_id = x.id)
      ) order by x.closes_at asc nulls last)
      from public.assessments x where x.status = 'published' and x.created_by <> (select uid from me)), '[]'::jsonb),
    'activity', coalesce((select jsonb_agg(jsonb_build_object('created_at', l.created_at, 'kind', l.kind))
      from public.learning_activity l where l.user_id = (select uid from me) and l.created_at >= now() - interval '14 days'), '[]'::jsonb)
  );
$$;
