-- 1.8d Flag details and teacher-applied penalties (behind features.quiz_integrity, the 1.8a switch).
-- * Each attempt keeps the integrity settings it started with (assessment_attempts.integrity). Switching the
--   feature on, or a teacher changing the settings, affects only attempts started afterwards. Switching it
--   off stops recording at once.
-- * Events record the question the student was on (question_no).
-- * attempt_penalties: a teacher's penalty on one submitted attempt, never automatic, always with a reason and
--   at least one counted flag (network events and leaves under 3 seconds never count, so can't be used).
--   Kinds: deduct N marks, score as zero, don't count the attempt (1.7), remove one remaining attempt.
--   Undo needs a reason. Every penalty and undo is audited and the student is notified in the app.
-- * Scores: assessment_results.raw_score keeps the marked score; score = greatest(0, raw - deductions), or 0.
-- * Penalties already applied stay in force when the switch is off. While off, only platform admins can apply
--   new ones; undo is always allowed.

-- ---------------------------------------------------------------------------
-- A. Settings fixed at the start of each attempt.
alter table public.assessment_attempts add column if not exists integrity jsonb;
alter table public.assessment_attempts add constraint assessment_attempts_integrity_size check (integrity is null or pg_column_size(integrity) < 2000);

-- The attempt's own settings while the switch is on; null otherwise (and for attempts started while it was off).
create or replace function private.attempt_integrity(p_attempt uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  select case when private.feature_enabled('quiz_integrity') then t.integrity end
  from public.assessment_attempts t where t.id = p_attempt;
$$;
revoke execute on function private.attempt_integrity(uuid) from public, anon, authenticated;

-- B. The question the student was on.
alter table public.attempt_events add column if not exists question_no smallint check (question_no between 1 and 500);

-- ---------------------------------------------------------------------------
-- C. Penalties.
create table public.attempt_penalties (
  id uuid primary key default gen_random_uuid(),
  attempt_id uuid not null references public.assessment_attempts (id) on delete cascade,
  assessment_id uuid not null references public.assessments (id) on delete cascade,
  learner_id uuid not null references auth.users (id) on delete cascade,
  kind text not null check (kind in ('deduct', 'zero', 'not_counted', 'remove_attempt')),
  marks numeric(8, 2) check ((kind = 'deduct') = (marks is not null) and (marks is null or marks > 0)),
  reason text not null check (char_length(btrim(reason)) between 10 and 300),
  event_ids bigint[] not null default '{}' check (cardinality(event_ids) <= 200),
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  undone_at timestamptz,
  undone_by uuid references auth.users (id) on delete set null,
  undo_reason text check (undo_reason is null or char_length(btrim(undo_reason)) between 10 and 300),
  check ((undone_at is null) = (undo_reason is null))
);
create index attempt_penalties_attempt_idx on public.attempt_penalties (attempt_id);
create index attempt_penalties_learner_idx on public.attempt_penalties (learner_id, assessment_id);
create index attempt_penalties_assessment_idx on public.attempt_penalties (assessment_id);
alter table public.attempt_penalties enable row level security;
-- Read: the student it is about (their own only), or anyone who manages the assessment. No write policies:
-- penalties are created and undone only through apply_penalty() / undo_penalty().
create policy attempt_penalties_read on public.attempt_penalties for select to authenticated
  using (learner_id = (select auth.uid()) or private.can_manage_assessment(assessment_id));
revoke all on public.attempt_penalties from anon, authenticated;
grant select on public.attempt_penalties to authenticated;

-- D. Scores keep the marked score next to the penalised one (null = no penalty).
alter table public.assessment_results add column if not exists raw_score numeric(8, 2);

-- Allowance: grants minus "remove one remaining attempt" penalties still in force.
create or replace function private.grant_summary(p_assessment uuid, p_user uuid)
returns table (extra integer, close_at timestamptz, extra_minutes integer)
language sql stable security definer set search_path = '' as $$
  select (coalesce(sum(g.extra_attempts), 0)
          - (select count(*) from public.attempt_penalties p where p.assessment_id = p_assessment and p.learner_id = p_user
             and p.kind = 'remove_attempt' and p.undone_at is null))::integer,
    max(g.new_close_at),
    (select g2.extra_minutes from public.attempt_grants g2 where g2.assessment_id = p_assessment and g2.learner_id = p_user and g2.extra_minutes is not null
     order by g2.created_at desc limit 1)::integer
  from public.attempt_grants g where g.assessment_id = p_assessment and g.learner_id = p_user;
$$;
revoke execute on function private.grant_summary(uuid, uuid) from public, anon;

-- Results: as in 1.7, then penalties in force (zero wins; deductions never take the score below 0).
create or replace function private.refresh_result(p_attempt uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_t public.assessment_attempts;
  v_a public.assessments;
  v_max numeric;
  v_raw numeric;
  v_score numeric;
  v_pending boolean;
  v_pct numeric;
  v_zero boolean;
  v_deduct numeric;
begin
  select * into v_t from public.assessment_attempts where id = p_attempt;
  if v_t.status = 'void' or v_t.not_counted then return; end if;
  select * into v_a from public.assessments where id = v_t.assessment_id;
  select coalesce(sum(coalesce(aq.marks_override, q.marks)), 0) into v_max
    from unnest(v_t.question_order) qid join public.assessment_questions aq on aq.question_id = qid and aq.assessment_id = v_a.id
    join public.questions q on q.id = qid;
  select coalesce(sum(awarded_marks), 0), coalesce(bool_or(needs_manual and awarded_marks is null), false)
    into v_raw, v_pending from public.attempt_answers where attempt_id = p_attempt;
  select coalesce(bool_or(p.kind = 'zero'), false), coalesce(sum(p.marks) filter (where p.kind = 'deduct'), 0)
    into v_zero, v_deduct from public.attempt_penalties p where p.attempt_id = p_attempt and p.undone_at is null;
  v_score := case when v_zero then 0 else greatest(0, v_raw - v_deduct) end;
  v_pct := case when v_max = 0 then 0 else round(100 * v_score / v_max, 2) end;
  insert into public.assessment_results (attempt_id, assessment_id, user_id, score, max_score, percentage, passed, pending_manual, graded_at, raw_score)
  values (p_attempt, v_a.id, v_t.user_id, v_score, v_max, v_pct, (not v_pending and v_pct >= v_a.pass_mark_pct), v_pending, now(),
          case when v_zero or v_deduct > 0 then v_raw end)
  on conflict (attempt_id) do update set score = excluded.score, max_score = excluded.max_score, percentage = excluded.percentage,
    passed = excluded.passed, pending_manual = excluded.pending_manual, graded_at = now(), raw_score = excluded.raw_score;
  update public.assessment_attempts set status = case when v_pending then 'submitted' else 'graded' end where id = p_attempt;
  if v_a.course_id is not null and not v_pending then
    perform private.recompute_course_progress(v_t.user_id, v_a.course_id);
  end if;
end $$;

-- Reverse "not counted" (used when a not-counted penalty is undone).
create or replace function private.include_attempt(p_attempt uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  update public.assessment_attempts set not_counted = false, not_counted_result = null where id = p_attempt and not_counted;
  perform private.refresh_result(p_attempt);
end $$;
revoke execute on function private.include_attempt(uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- E. Apply and undo.
create or replace function private.penalty_text(p_kind text, p_marks numeric)
returns text language sql immutable set search_path = '' as $$
  select case p_kind
    when 'deduct' then rtrim(to_char(p_marks, 'FM999990.99'), '.') || case when p_marks = 1 then ' mark' else ' marks' end || ' deducted'
    when 'zero' then 'Attempt scored as zero'
    when 'not_counted' then 'Attempt not counted'
    when 'remove_attempt' then 'One remaining attempt removed' end;
$$;
revoke execute on function private.penalty_text(text, numeric) from public, anon;

create or replace function public.apply_penalty(p_attempt uuid, p_kind text, p_reason text, p_events bigint[], p_marks numeric default null)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := private.require_user();
  v_t public.assessment_attempts;
  v_a public.assessments;
  v_ok integer;
  v_used integer;
  v_id uuid;
begin
  select * into v_t from public.assessment_attempts where id = p_attempt for update;
  if not found or not private.can_manage_assessment(v_t.assessment_id) then raise exception 'Not allowed' using errcode = '42501'; end if;
  if not (private.feature_enabled('quiz_integrity') or private.is_platform_admin()) then
    raise exception 'Quiz integrity is switched off' using errcode = 'P0001';
  end if;
  select * into v_a from public.assessments where id = v_t.assessment_id;
  if v_t.status not in ('submitted', 'graded') then raise exception 'Penalties can only be given on a submitted attempt' using errcode = 'P0001'; end if;
  if p_kind is null or p_kind not in ('deduct', 'zero', 'not_counted', 'remove_attempt') then raise exception 'Choose a penalty' using errcode = '22023'; end if;
  if char_length(btrim(coalesce(p_reason, ''))) not between 10 and 300 then raise exception 'Give a reason (10 to 300 characters)' using errcode = '22023'; end if;
  -- The flags the penalty is for: at least one, all on this attempt, all counted (never network or under 3 s).
  if p_events is null or cardinality(p_events) = 0 then raise exception 'Choose at least one flag the penalty is for' using errcode = '22023'; end if;
  if cardinality(p_events) > 200 then raise exception 'Too many flags' using errcode = '22023'; end if;
  select count(*) into v_ok from public.attempt_events e where e.attempt_id = p_attempt and e.counts and e.id = any (p_events);
  if v_ok <> (select count(distinct x) from unnest(p_events) x) then
    raise exception 'Network issues and leaves under 3 seconds can''t be used for a penalty' using errcode = '22023';
  end if;
  if p_kind = 'deduct' then
    if p_marks is null or p_marks <= 0 or p_marks > 10000 then raise exception 'Enter the marks to deduct' using errcode = '22023'; end if;
  else
    p_marks := null;
  end if;
  if p_kind in ('deduct', 'zero', 'not_counted') and v_t.not_counted then
    raise exception 'This attempt is already not counted' using errcode = 'P0001';
  end if;
  if p_kind in ('zero', 'not_counted') and exists (select 1 from public.attempt_penalties p where p.attempt_id = p_attempt and p.kind = p_kind and p.undone_at is null) then
    raise exception 'This penalty is already in force' using errcode = 'P0001';
  end if;
  if p_kind = 'remove_attempt' then
    select count(*) into v_used from public.assessment_attempts t where t.assessment_id = v_t.assessment_id and t.user_id = v_t.user_id;
    if v_used >= v_a.max_attempts + (select s.extra from private.grant_summary(v_t.assessment_id, v_t.user_id) s) then
      raise exception 'This student has no attempts left to remove' using errcode = 'P0001';
    end if;
  end if;

  insert into public.attempt_penalties (attempt_id, assessment_id, learner_id, kind, marks, reason, event_ids, created_by)
  values (p_attempt, v_t.assessment_id, v_t.user_id, p_kind, p_marks, btrim(p_reason), array(select distinct x from unnest(p_events) x), v_uid)
  returning id into v_id;
  if p_kind in ('deduct', 'zero') then perform private.refresh_result(p_attempt);
  elsif p_kind = 'not_counted' then perform private.exclude_attempt(p_attempt, v_uid);
  end if;

  perform private.audit('penalty.apply', 'attempt_penalty', v_id::text,
    jsonb_build_object('attempt_id', p_attempt, 'learner_id', v_t.user_id, 'kind', p_kind, 'marks', p_marks, 'reason', btrim(p_reason), 'event_ids', p_events),
    coalesce((select c.school_id from public.courses c where c.id = v_a.course_id), (select k.school_id from public.school_classes k where k.id = v_a.class_id)));
  perform private.notify(v_t.user_id, 'penalty', 'Penalty on ' || v_a.title || ' (attempt ' || v_t.attempt_no || ')',
    private.penalty_text(p_kind, p_marks) || '. Reason: ' || btrim(p_reason),
    '/learn/assessments/attempt/' || p_attempt, jsonb_build_object('assessment_id', v_a.id, 'attempt_id', p_attempt));
  return v_id;
end $$;
revoke execute on function public.apply_penalty(uuid, text, text, bigint[], numeric) from public, anon;
grant execute on function public.apply_penalty(uuid, text, text, bigint[], numeric) to authenticated;

create or replace function public.undo_penalty(p_penalty uuid, p_reason text)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := private.require_user();
  v_p public.attempt_penalties;
  v_t public.assessment_attempts;
  v_a public.assessments;
begin
  select * into v_p from public.attempt_penalties where id = p_penalty for update;
  if not found or not private.can_manage_assessment(v_p.assessment_id) then raise exception 'Not allowed' using errcode = '42501'; end if;
  if v_p.undone_at is not null then raise exception 'This penalty was already undone' using errcode = 'P0001'; end if;
  if char_length(btrim(coalesce(p_reason, ''))) not between 10 and 300 then raise exception 'Give a reason (10 to 300 characters)' using errcode = '22023'; end if;
  select * into v_t from public.assessment_attempts where id = v_p.attempt_id for update;
  select * into v_a from public.assessments where id = v_p.assessment_id;
  update public.attempt_penalties set undone_at = now(), undone_by = v_uid, undo_reason = btrim(p_reason) where id = p_penalty;
  if v_p.kind in ('deduct', 'zero') then perform private.refresh_result(v_p.attempt_id);
  elsif v_p.kind = 'not_counted' then perform private.include_attempt(v_p.attempt_id);
  end if;
  perform private.audit('penalty.undo', 'attempt_penalty', p_penalty::text,
    jsonb_build_object('attempt_id', v_p.attempt_id, 'learner_id', v_p.learner_id, 'kind', v_p.kind, 'marks', v_p.marks, 'reason', btrim(p_reason)),
    coalesce((select c.school_id from public.courses c where c.id = v_a.course_id), (select k.school_id from public.school_classes k where k.id = v_a.class_id)));
  perform private.notify(v_p.learner_id, 'penalty_undone', 'Penalty removed on ' || v_a.title || ' (attempt ' || v_t.attempt_no || ')',
    private.penalty_text(v_p.kind, v_p.marks) || ' — removed. Reason: ' || btrim(p_reason),
    '/learn/assessments/attempt/' || v_p.attempt_id, jsonb_build_object('assessment_id', v_a.id, 'attempt_id', v_p.attempt_id));
end $$;
revoke execute on function public.undo_penalty(uuid, text) from public, anon;
grant execute on function public.undo_penalty(uuid, text) to authenticated;

-- Penalties for display (names resolved). Managers get all; the student gets their own.
create or replace function private.penalty_list(p_attempt uuid, p_manager boolean)
returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', p.id, 'kind', p.kind, 'marks', p.marks, 'reason', p.reason, 'event_ids', p.event_ids,
      'created_at', p.created_at, 'undone_at', p.undone_at, 'undo_reason', p.undo_reason, 'text', private.penalty_text(p.kind, p.marks))
    || case when p_manager then jsonb_build_object('created_by_name', coalesce(private.display_name(p.created_by), 'Former staff'),
      'undone_by_name', case when p.undone_by is not null then coalesce(private.display_name(p.undone_by), 'Former staff') end) else '{}'::jsonb end
    order by p.created_at), '[]'::jsonb)
  from public.attempt_penalties p where p.attempt_id = p_attempt;
$$;
revoke execute on function private.penalty_list(uuid, boolean) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- G. Flag details for one attempt (teachers and admins of the assessment).
create or replace function public.attempt_flags(p_attempt uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_t public.assessment_attempts; v_r public.assessment_results;
begin
  perform private.require_user();
  select * into v_t from public.assessment_attempts where id = p_attempt;
  if not found or not private.can_manage_assessment(v_t.assessment_id) then raise exception 'Not allowed' using errcode = '42501'; end if;
  select * into v_r from public.assessment_results where attempt_id = p_attempt;
  return jsonb_build_object(
    'attempt', jsonb_build_object('id', v_t.id, 'attempt_no', v_t.attempt_no, 'status', v_t.status, 'started_at', v_t.started_at,
      'submitted_at', v_t.submitted_at, 'not_counted', v_t.not_counted, 'auto_reason', v_t.auto_reason, 'learner_name', private.display_name(v_t.user_id),
      'questions', cardinality(v_t.question_order), 'integrity', v_t.integrity),
    'score', case when v_r.attempt_id is not null then jsonb_build_object('score', v_r.score, 'raw_score', v_r.raw_score, 'max_score', v_r.max_score,
      'percentage', v_r.percentage, 'pending_manual', v_r.pending_manual)
      else v_t.not_counted_result end,
    'events', coalesce((select jsonb_agg(jsonb_build_object('id', e.id, 'type', e.type, 'at', e.started_at, 'seconds', e.seconds, 'counts', e.counts,
      'detail', e.detail, 'question_no', e.question_no) order by e.started_at, e.id) from public.attempt_events e where e.attempt_id = p_attempt), '[]'::jsonb),
    'penalties', private.penalty_list(p_attempt, true),
    'can_apply', v_t.status in ('submitted', 'graded') and (private.feature_enabled('quiz_integrity') or private.is_platform_admin()));
end $$;
revoke execute on function public.attempt_flags(uuid) from public, anon;
grant execute on function public.attempt_flags(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- save_progress: as in 1.8a, but with the attempt's own settings and the question number.
create or replace function public.save_progress(p_attempt uuid, p_answers jsonb default '{}'::jsonb, p_events jsonb default '[]'::jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := private.require_user();
  v_t public.assessment_attempts;
  v_s jsonb;
  e jsonb;
  v_have integer;
  v_type text; v_at timestamptz; v_secs integer; v_off boolean; v_q integer;
  v_msg text;
  v_leaves integer := 0;
  v_flags integer := 0;
  v_submitted boolean := false;
begin
  select * into v_t from public.assessment_attempts where id = p_attempt;
  if not found or v_t.user_id <> v_uid then raise exception 'Attempt not found' using errcode = '42501'; end if;
  if p_events is not null and jsonb_typeof(p_events) <> 'array' then raise exception 'Invalid events' using errcode = '22023'; end if;
  if jsonb_array_length(coalesce(p_events, '[]'::jsonb)) > 50 then raise exception 'Too many events in one batch' using errcode = '22023'; end if;
  v_s := private.attempt_integrity(p_attempt);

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
      begin v_q := (e ->> 'q')::integer; exception when others then v_q := null; end;
      if v_q is not null and (v_q < 1 or v_q > least(cardinality(v_t.question_order), 500)) then v_q := null; end if;
      v_off := coalesce(e ->> 'offline', 'false') = 'true';
      insert into public.attempt_events (attempt_id, client_id, type, started_at, seconds, counts, detail, question_no)
      values (p_attempt, left(e ->> 'id', 40), v_type, v_at, v_secs, private.event_counts(v_type, v_secs, v_off),
              case when v_off and v_type <> 'offline' then 'While offline' else left(e ->> 'detail', 200) end, v_q)
      on conflict (attempt_id, client_id) where client_id is not null do nothing;
      if found then v_have := v_have + 1; end if;
    end loop;
  end if;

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

-- start_attempt: as in 1.8a, and the attempt keeps a copy of the settings in force when it starts.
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
  v_s jsonb;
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
    raise exception 'You have used all % attempt(s)', greatest(v_a.max_attempts + v_g.extra, 0) using errcode = 'P0001';
  end if;
  v_order := array(
    select aq.question_id from public.assessment_questions aq where aq.assessment_id = p_assessment
    order by case when v_a.shuffle_questions then random() else aq.position end, aq.position);
  if cardinality(v_order) = 0 then raise exception 'This assessment has no questions yet' using errcode = 'P0001'; end if;
  v_s := private.integrity_settings(p_assessment);
  v_pool := (v_s ->> 'pool_size')::integer;
  if v_pool is not null and v_pool < cardinality(v_order) then
    v_pick := array(select x from unnest(v_order) x order by random() limit v_pool);
    v_order := array(select x from unnest(v_order) with ordinality u(x, n) where x = any (v_pick) order by n);
  end if;
  insert into public.assessment_attempts (assessment_id, user_id, attempt_no, question_order, deadline_at, integrity)
  values (p_assessment, v_uid, v_count + 1, v_order,
    case when v_a.duration_minutes is not null or v_close is not null then
      least(coalesce(now() + make_interval(mins => v_a.duration_minutes + coalesce(v_g.extra_minutes, 0)), 'infinity'::timestamptz), coalesce(v_close, 'infinity'::timestamptz))
    end,
    v_s - 'pool_size')
  returning id into v_id;
  return v_id;
end $$;

-- get_attempt: as in 1.8a with the attempt's own settings; adds penalties (the student sees their own, as in the notification).
create or replace function public.get_attempt(p_attempt uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v jsonb; v_t public.assessment_attempts; v_s jsonb; v_raw numeric; v_mgr boolean;
begin
  v := private.get_attempt_base(p_attempt);
  select * into v_t from public.assessment_attempts where id = p_attempt;
  v_mgr := coalesce((v ->> 'is_manager')::boolean, false);
  v := jsonb_set(v, '{attempt}', (v -> 'attempt') || jsonb_build_object('not_counted', v_t.not_counted, 'void', v_t.status = 'void', 'auto_reason', v_t.auto_reason));
  if v_t.not_counted and (v ->> 'released')::boolean then
    v := jsonb_set(v, '{result}', coalesce(v_t.not_counted_result, '{}'::jsonb) || '{"not_counted": true}'::jsonb);
  elsif jsonb_typeof(v -> 'result') = 'object' then
    select r.raw_score into v_raw from public.assessment_results r where r.attempt_id = p_attempt;
    v := jsonb_set(v, '{result}', (v -> 'result') || jsonb_build_object('raw_score', v_raw));
  end if;
  v_s := private.attempt_integrity(p_attempt);
  if v_s is not null and v_t.user_id = (select auth.uid()) then
    v := v || jsonb_build_object('integrity', v_s || jsonb_build_object('leaves', private.attempt_leaves(p_attempt)));
  end if;
  if v_mgr then
    v := v || jsonb_build_object('events', coalesce((
      select jsonb_agg(jsonb_build_object('id', e.id, 'type', e.type, 'at', e.started_at, 'seconds', e.seconds, 'counts', e.counts, 'detail', e.detail,
        'question_no', e.question_no) order by e.started_at, e.id)
      from public.attempt_events e where e.attempt_id = p_attempt), '[]'::jsonb),
      'penalties', private.penalty_list(p_attempt, true));
  elsif v_t.user_id = (select auth.uid()) then -- the student was already told in the app
    v := v || jsonb_build_object('penalties', private.penalty_list(p_attempt, false));
  end if;
  return v;
end $$;
revoke execute on function public.get_attempt(uuid) from public, anon;
grant execute on function public.get_attempt(uuid) to authenticated;

-- Results & marking: as in 1.8a, plus the marked score and the penalties in force.
drop function if exists public.assessment_results_overview(uuid);
create function public.assessment_results_overview(p_assessment uuid)
returns table (attempt_id uuid, user_id uuid, learner_name text, attempt_no integer, status text, started_at timestamptz, submitted_at timestamptz,
               score numeric, max_score numeric, percentage numeric, passed boolean, pending_manual boolean, not_counted boolean, allowed_attempts integer,
               flags integer, leaves integer, offline_minutes integer, auto_reason text, raw_score numeric, penalties jsonb)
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
      coalesce(ev.flags, 0), coalesce(ev.leaves, 0), coalesce(ev.offline_minutes, 0), t.auto_reason,
      coalesce(r.raw_score, (t.not_counted_result ->> 'raw_score')::numeric),
      (select jsonb_agg(jsonb_build_object('id', p.id, 'kind', p.kind, 'marks', p.marks, 'text', private.penalty_text(p.kind, p.marks)) order by p.created_at)
       from public.attempt_penalties p where p.attempt_id = t.id and p.undone_at is null)
    from public.assessment_attempts t left join public.assessment_results r on r.attempt_id = t.id
    left join lateral (
      select (count(*) filter (where e.counts))::integer as flags,
             (count(*) filter (where e.counts and e.type in ('left', 'fullscreen_exit')))::integer as leaves,
             ceil(coalesce(sum(e.seconds) filter (where e.type = 'offline'), 0) / 60.0)::integer as offline_minutes
      from public.attempt_events e where e.attempt_id = t.id) ev on true
    where t.assessment_id = p_assessment
    union all
    select null, au.user_id, private.display_name(au.user_id), 0, 'not_started', null, null, null, null, null, null, null, false,
      v_a.max_attempts + (select s.extra from private.grant_summary(p_assessment, au.user_id) s), 0, 0, 0, null, null, null
    from private.audience(v_a.course_id, v_a.class_id) au
    where not exists (select 1 from public.assessment_attempts t where t.assessment_id = p_assessment and t.user_id = au.user_id)
      and au.user_id <> v_a.created_by
    order by 7 desc nulls first, 3;
end $$;
revoke execute on function public.assessment_results_overview(uuid) from public, anon;
grant execute on function public.assessment_results_overview(uuid) to authenticated;

-- Not-counted copies keep the marked score too.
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
      select jsonb_build_object('score', r.score, 'max_score', r.max_score, 'percentage', r.percentage, 'passed', r.passed,
        'pending_manual', r.pending_manual, 'raw_score', r.raw_score)
      from public.assessment_results r where r.attempt_id = p_attempt)
  where id = p_attempt;
  delete from public.assessment_results where attempt_id = p_attempt;
  select course_id into v_course from public.assessments where id = v_t.assessment_id;
  if v_course is not null then perform private.recompute_course_progress(v_t.user_id, v_course); end if;
end $$;
revoke execute on function private.exclude_attempt(uuid, uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- H. Student views: the work list and Grade history show penalties in force.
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
  pen as (select p.attempt_id, p.assessment_id, p.kind, p.marks, p.reason from public.attempt_penalties p
          where p.learner_id = (select uid from me) and p.undone_at is null),
  att as (select t.id, t.assessment_id, t.status, t.attempt_no, t.started_at, t.submitted_at, t.deadline_at, t.not_counted,
            (select jsonb_agg(jsonb_build_object('kind', p.kind, 'marks', p.marks, 'reason', p.reason)) from pen p where p.attempt_id = t.id) as penalties
          from public.assessment_attempts t where t.user_id = (select uid from me)),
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
          'percentage', r.percentage, 'passed', r.passed, 'pending_manual', r.pending_manual, 'raw_score', r.raw_score)
          from res r where r.assessment_id = x.id order by r.percentage desc nulls last limit 1),
        'grant', (select jsonb_build_object('extra_attempts', g.extra, 'close_at', g.close_at, 'extra_minutes', g.extra_minutes, 'reason', g.reason) from gr g where g.assessment_id = x.id),
        'removed_attempts', (select count(*) from pen p where p.assessment_id = x.id and p.kind = 'remove_attempt')
      ) order by x.closes_at asc nulls last)
      from public.assessments x where x.status = 'published' and x.created_by <> (select uid from me)), '[]'::jsonb),
    'activity', coalesce((select jsonb_agg(jsonb_build_object('created_at', l.created_at, 'kind', l.kind))
      from public.learning_activity l where l.user_id = (select uid from me) and l.created_at >= now() - interval '14 days'), '[]'::jsonb)
  );
$$;

drop function if exists public.my_grade_history(timestamptz, text, integer);
create function public.my_grade_history(p_before timestamptz default null, p_before_key text default null, p_limit integer default 20)
returns table (row_key text, kind text, item_id uuid, title text, group_id uuid, group_name text,
               score numeric, max_score numeric, pct numeric, absent boolean, class_average numeric, graded_at timestamptz, link text, attempts jsonb,
               penalty jsonb)
language sql stable security definer set search_path = '' as $$
  with me as (select (select auth.uid()) as uid),
  allowed as (select (select uid from me) is not null and (private.feature_enabled('grade_history') or private.is_platform_admin()) as ok),
  best as (
    select distinct on (r.assessment_id) r.assessment_id, r.attempt_id, r.score, r.max_score, r.percentage, r.graded_at
    from public.assessment_results r
    where r.user_id = (select uid from me) and not r.pending_manual and private.results_released(r.assessment_id)
    order by r.assessment_id, r.percentage desc, r.graded_at desc
  ),
  items as (
    select 'assessment:' || a.id as row_key, 'assessment'::text as kind, a.id as item_id, a.title, coalesce(a.course_id, a.class_id) as group_id,
           coalesce(c.title, k.name) as group_name, b.score, b.max_score, b.percentage as pct, false as absent, b.graded_at, '/learn/assessments/' || a.id as link,
           b.attempt_id
    from best b join public.assessments a on a.id = b.assessment_id
    left join public.courses c on c.id = a.course_id left join public.school_classes k on k.id = a.class_id
    union all
    select 'assignment:' || s.id, 'assignment', s.id, s.title, coalesce(s.course_id, s.class_id), coalesce(c.title, k.name),
           g.score, s.max_marks, round(100 * g.score / nullif(s.max_marks, 0), 2), false, g.graded_at, '/learn/assignments/' || s.id, null::uuid
    from public.submission_grades g
    join public.assignment_submissions sb on sb.id = g.submission_id
    join public.assignments s on s.id = sb.assignment_id
    left join public.courses c on c.id = s.course_id left join public.school_classes k on k.id = s.class_id
    where sb.user_id = (select uid from me) and g.released
    union all
    select 'score:' || sh.id, 'score', sh.id, sh.title, sh.class_id, k.name,
           e.score, sh.max_score, round(100 * e.score / sh.max_score, 2), e.absent, sh.released_at, '/learn/scores', null::uuid
    from public.score_entries e
    join public.score_sheets sh on sh.id = e.sheet_id and sh.status = 'released'
    join public.school_classes k on k.id = sh.class_id
    where e.user_id = (select uid from me) and (e.score is not null or e.absent)
      and exists (select 1 from public.class_enrolments ce where ce.class_id = sh.class_id and ce.user_id = e.user_id and ce.status = 'active')
  ),
  page as (
    select i.* from items i
    where (select ok from allowed)
      and (p_before is null or (i.graded_at, i.row_key) < (p_before, coalesce(p_before_key, '')))
    order by i.graded_at desc, i.row_key desc
    limit least(greatest(coalesce(p_limit, 20), 1), 50)
  )
  select p.row_key, p.kind, p.item_id, p.title, p.group_id, p.group_name, p.score, p.max_score, p.pct, p.absent,
    case p.kind
      when 'assessment' then (
        select case when count(*) >= 5 then round(avg(x.best), 1) end
        from (select max(r.percentage) as best from public.assessment_results r
              where r.assessment_id = p.item_id and not r.pending_manual group by r.user_id) x)
      when 'assignment' then (
        select case when count(*) >= 5 then round(avg(100 * g.score / nullif(s.max_marks, 0)), 1) end
        from public.assignment_submissions sb
        join public.submission_grades g on g.submission_id = sb.id and g.released
        join public.assignments s on s.id = sb.assignment_id
        where sb.assignment_id = p.item_id)
      else (
        select case when sh.show_class_stats and count(*) >= 5 then round(avg(100 * e.score / sh.max_score), 1) end
        from public.score_sheets sh join public.score_entries e on e.sheet_id = sh.id and e.score is not null
        where sh.id = p.item_id group by sh.show_class_stats)
    end,
    p.graded_at, p.link,
    case when p.kind = 'assessment' then (
      select jsonb_agg(jsonb_build_object('no', t.attempt_no, 'pct', coalesce(r.percentage, (t.not_counted_result ->> 'percentage')::numeric),
               'at', coalesce(r.graded_at, t.submitted_at), 'not_counted', t.not_counted,
               'penalties', (select jsonb_agg(jsonb_build_object('text', private.penalty_text(pp.kind, pp.marks), 'reason', pp.reason) order by pp.created_at)
                             from public.attempt_penalties pp where pp.attempt_id = t.id and pp.undone_at is null)) order by t.attempt_no)
      from public.assessment_attempts t left join public.assessment_results r on r.attempt_id = t.id
      where t.assessment_id = p.item_id and t.user_id = (select uid from me) and t.status <> 'void'
        and ((r.attempt_id is not null and not r.pending_manual) or (t.not_counted and not coalesce((t.not_counted_result ->> 'pending_manual')::boolean, false))))
    end,
    -- Penalties in force on the attempt shown as the row's score.
    case when p.attempt_id is not null then (
      select jsonb_agg(jsonb_build_object('text', private.penalty_text(pp.kind, pp.marks), 'reason', pp.reason) order by pp.created_at)
      from public.attempt_penalties pp where pp.attempt_id = p.attempt_id and pp.undone_at is null)
    end
  from page p
  order by p.graded_at desc, p.row_key desc;
$$;
revoke execute on function public.my_grade_history(timestamptz, text, integer) from public, anon;
grant execute on function public.my_grade_history(timestamptz, text, integer) to authenticated;
