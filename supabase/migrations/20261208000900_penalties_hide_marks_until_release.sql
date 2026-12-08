-- 1.8d follow-up (owner, 8 Dec): before results are released the student sees the penalty and its reason,
-- but no marks — not the mark before the penalty, not after it, and not the number of marks deducted.
-- "Scored as zero" also gives the mark away, so before release both mark penalties read the same.
-- Marks appear once results are released. "Don't count" and "remove one attempt" show no marks, so they are unchanged.

-- What the student is told about a penalty.
create or replace function private.student_penalty_text(p_kind text, p_marks numeric, p_released boolean)
returns text language sql immutable set search_path = '' as $$
  select case when p_released or p_kind in ('not_counted', 'remove_attempt') then private.penalty_text(p_kind, p_marks)
              else 'Penalty on your marks (shown when results are released)' end;
$$;
revoke execute on function private.student_penalty_text(text, numeric, boolean) from public, anon;

-- Students read their own penalties directly only once results are released (the table holds the marks).
drop policy if exists attempt_penalties_read on public.attempt_penalties;
create policy attempt_penalties_read on public.attempt_penalties for select to authenticated
  using ((learner_id = (select auth.uid()) and private.results_released(assessment_id)) or private.can_manage_assessment(assessment_id));

-- The calling student's penalties in force, with marks hidden until results are released.
create or replace function private.my_penalties()
returns table (attempt_id uuid, assessment_id uuid, kind text, marks numeric, reason text, text text)
language sql stable security definer set search_path = '' as $$
  select p.attempt_id, p.assessment_id, p.kind,
    case when r.ok then p.marks end, p.reason, private.student_penalty_text(p.kind, p.marks, r.ok)
  from public.attempt_penalties p
  cross join lateral (select private.results_released(p.assessment_id) as ok) r
  where p.learner_id = (select auth.uid()) and p.undone_at is null;
$$;
revoke execute on function private.my_penalties() from public, anon;
grant execute on function private.my_penalties() to authenticated;

-- Notifications: no marks if results are not released yet.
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
    private.student_penalty_text(p_kind, p_marks, private.results_released(v_a.id)) || '. Reason: ' || btrim(p_reason),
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
    private.student_penalty_text(v_p.kind, v_p.marks, private.results_released(v_a.id)) || ' — removed. Reason: ' || btrim(p_reason),
    '/learn/assessments/attempt/' || v_p.attempt_id, jsonb_build_object('assessment_id', v_a.id, 'attempt_id', v_p.attempt_id));
end $$;
revoke execute on function public.undo_penalty(uuid, text) from public, anon;
grant execute on function public.undo_penalty(uuid, text) to authenticated;

-- get_attempt: the student's penalties without marks until results are released.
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
    -- Before results are released: the penalty and its reason, but no marks.
    v := v || jsonb_build_object('penalties', coalesce((
      select jsonb_agg(case when (v ->> 'released')::boolean then x
                            else (x - 'marks') || jsonb_build_object('text', private.student_penalty_text(x ->> 'kind', (x ->> 'marks')::numeric, false)) end)
      from jsonb_array_elements(private.penalty_list(p_attempt, false)) x), '[]'::jsonb));
  end if;
  return v;
end $$;
revoke execute on function public.get_attempt(uuid) from public, anon;
grant execute on function public.get_attempt(uuid) to authenticated;

-- learner_work: penalties come through my_penalties() (marks hidden until release).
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
  pen as (select p.attempt_id, p.assessment_id, p.kind, p.marks, p.reason, p.text from private.my_penalties() p),
  att as (select t.id, t.assessment_id, t.status, t.attempt_no, t.started_at, t.submitted_at, t.deadline_at, t.not_counted,
            (select jsonb_agg(jsonb_build_object('kind', p.kind, 'marks', p.marks, 'reason', p.reason, 'text', p.text)) from pen p where p.attempt_id = t.id) as penalties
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
