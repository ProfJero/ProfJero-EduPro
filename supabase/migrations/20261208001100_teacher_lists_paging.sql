-- 1.9b Paging for teacher lists.
-- my_students, assessment_results_overview and assignment_submissions_overview take an optional
-- page (p_limit, p_offset) and name search (p_search). Without p_limit they return every row as
-- before (CSV export). Every row carries the total for the search, so the page and its total come
-- in one request, and the Results/Submissions summaries are counted over the whole list (not the
-- page), so the badges above the table stay right.
-- Quiz results are paged by student, not by attempt: a student's attempts stay together.

-- ---------------------------------------------------------------------------
-- Students I teach
drop function if exists public.my_students();
create function public.my_students(p_search text default null, p_limit integer default null, p_offset integer default 0)
returns table (user_id uuid, name text, avatar_url text, contexts text[], avg_progress numeric, last_activity_at timestamptz, total_count bigint)
language plpgsql stable security definer set search_path = '' as $$
#variable_conflict use_column
declare v_uid uuid := private.require_user();
  v_q text := nullif(btrim(left(coalesce(p_search, ''), 100)), '');
begin
  return query
    with mine as (
      select e.user_id as uid, c.title as ctx, e.progress_pct as prog, e.last_activity_at as seen
      from public.course_enrolments e join public.courses c on c.id = e.course_id
      where e.status <> 'dropped' and private.can_manage_course(c.id) and e.user_id <> v_uid
      union all
      select ce.user_id, sc.name || coalesce(' ' || sc.stream, ''), null::numeric, null::timestamptz
      from public.class_enrolments ce join public.class_teachers ct on ct.class_id = ce.class_id and ct.user_id = v_uid
      join public.school_classes sc on sc.id = ce.class_id
      where ce.status = 'active'
    ),
    per as (
      select m.uid, private.display_name(m.uid) as nm, array_agg(distinct m.ctx) as ctxs, round(avg(m.prog), 1) as prog, max(m.seen) as seen
      from mine m group by m.uid
    ),
    hit as (select p.*, count(*) over () as total from per p
            where v_q is null or p.nm ilike '%' || replace(replace(replace(v_q, '\', '\\'), '%', '\%'), '_', '\_') || '%')
    select h.uid, h.nm, (select pr.avatar_url from public.profiles pr where pr.id = h.uid), h.ctxs, h.prog, h.seen, h.total
    from hit h
    order by h.nm, h.uid
    limit least(coalesce(p_limit, 2000), 2000) offset greatest(coalesce(p_offset, 0), 0);
end $$;
revoke execute on function public.my_students(text, integer, integer) from public, anon;
grant execute on function public.my_students(text, integer, integer) to authenticated;

-- ---------------------------------------------------------------------------
-- Quiz results (one row per attempt, plus one "not started" row per student with no attempt)
drop function if exists public.assessment_results_overview(uuid);
create function public.assessment_results_overview(p_assessment uuid, p_limit integer default null, p_offset integer default 0, p_search text default null)
returns table (attempt_id uuid, user_id uuid, learner_name text, attempt_no integer, status text, started_at timestamptz, submitted_at timestamptz,
               score numeric, max_score numeric, percentage numeric, passed boolean, pending_manual boolean, not_counted boolean, allowed_attempts integer,
               flags integer, leaves integer, offline_minutes integer, auto_reason text, raw_score numeric, penalties jsonb,
               total_count bigint, submitted_count bigint, marking_count bigint, average_pct numeric)
language plpgsql stable security definer set search_path = '' as $$
#variable_conflict use_column
declare v_a public.assessments;
  v_q text := nullif(btrim(left(coalesce(p_search, ''), 100)), '');
begin
  perform private.require_user();
  if not private.can_manage_assessment(p_assessment) then raise exception 'Not allowed' using errcode = '42501'; end if;
  select * into v_a from public.assessments where id = p_assessment;
  return query
    with base (aid, uid, nm, ano, st, started, submitted, sc, mx, pc, ps, pm, nc, allowed, fl, lv, offm, ar, raw, pen) as (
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
    ),
    -- Summary over the whole quiz (not the page, not the search).
    summ as (
      select count(*) filter (where b.aid is not null and b.st not in ('in_progress', 'void') and not b.nc) as subm,
             count(*) filter (where b.pm and not b.nc) as marking,
             avg(b.pc) filter (where b.aid is not null and b.st not in ('in_progress', 'void') and not b.nc) as avg_pc
      from base b
    ),
    hit as (select b.* from base b
            where v_q is null or b.nm ilike '%' || replace(replace(replace(v_q, '\', '\\'), '%', '\%'), '_', '\_') || '%'),
    -- Students in order: unfinished first (in progress or not started), then the latest submission, then name.
    students as (
      select h.uid, row_number() over (order by bool_or(h.submitted is null) desc, max(h.submitted) desc nulls first, min(h.nm), h.uid) as rn,
             count(*) over () as total
      from hit h group by h.uid
    )
    select h.aid, h.uid, h.nm, h.ano, h.st, h.started, h.submitted, h.sc, h.mx, h.pc, h.ps, h.pm, h.nc, h.allowed, h.fl, h.lv, h.offm, h.ar, h.raw, h.pen,
      s.total, sm.subm, sm.marking, sm.avg_pc
    from hit h join students s on s.uid = h.uid cross join summ sm
    where p_limit is null or (s.rn > greatest(coalesce(p_offset, 0), 0) and s.rn <= greatest(coalesce(p_offset, 0), 0) + least(p_limit, 500))
    order by s.rn, h.ano desc;
end $$;
revoke execute on function public.assessment_results_overview(uuid, integer, integer, text) from public, anon;
grant execute on function public.assessment_results_overview(uuid, integer, integer, text) to authenticated;

-- ---------------------------------------------------------------------------
-- Assignment submissions (one row per student)
drop function if exists public.assignment_submissions_overview(uuid);
create function public.assignment_submissions_overview(p_assignment uuid, p_limit integer default null, p_offset integer default 0, p_search text default null)
returns table (user_id uuid, learner_name text, submission_id uuid, status text, submitted_at timestamptz, is_late boolean,
               score numeric, graded_at timestamptz, file_count bigint,
               total_count bigint, submitted_count bigint, graded_count bigint, missing_count bigint, late_count bigint)
language plpgsql stable security definer set search_path = '' as $$
#variable_conflict use_column
declare v_a public.assignments;
  v_q text := nullif(btrim(left(coalesce(p_search, ''), 100)), '');
begin
  perform private.require_user();
  if not private.can_manage_assignment(p_assignment) then raise exception 'Not allowed' using errcode = '42501'; end if;
  select * into v_a from public.assignments where id = p_assignment;
  return query
    with audience as (
      select a.user_id as uid from private.audience(v_a.course_id, v_a.class_id) a
      union select s.user_id from public.assignment_submissions s where s.assignment_id = p_assignment
    ),
    base as (
      select au.uid, private.display_name(au.uid) as nm, s.id as sid, coalesce(s.status, 'missing') as st, s.submitted_at as sub,
        coalesce(s.is_late, false) as late, g.score as sc, g.graded_at as gat,
        (select count(*) from public.submission_files f where f.submission_id = s.id) as files
      from audience au
      left join public.assignment_submissions s on s.assignment_id = p_assignment and s.user_id = au.uid
      left join public.submission_grades g on g.submission_id = s.id
      where au.uid <> v_a.created_by
    ),
    summ as (
      select count(*) filter (where b.st = 'submitted') as subm, count(*) filter (where b.st = 'graded') as graded,
             count(*) filter (where b.st in ('missing', 'draft')) as missing, count(*) filter (where b.late) as late
      from base b
    ),
    hit as (select b.*, count(*) over () as total from base b
            where v_q is null or b.nm ilike '%' || replace(replace(replace(v_q, '\', '\\'), '%', '\%'), '_', '\_') || '%')
    select h.uid, h.nm, h.sid, h.st, h.sub, h.late, h.sc, h.gat, h.files, h.total, sm.subm, sm.graded, sm.missing, sm.late
    from hit h cross join summ sm
    order by (h.st = 'submitted') desc, h.nm, h.uid
    limit least(coalesce(p_limit, 5000), 5000) offset greatest(coalesce(p_offset, 0), 0);
end $$;
revoke execute on function public.assignment_submissions_overview(uuid, integer, integer, text) from public, anon;
grant execute on function public.assignment_submissions_overview(uuid, integer, integer, text) to authenticated;
