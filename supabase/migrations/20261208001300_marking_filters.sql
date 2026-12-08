-- Marking: filter and sort quiz Results and assignment Submissions.
-- assessment_results_overview and assignment_submissions_overview take p_show (a filter) and p_sort.
-- The default sort puts work that needs marking first, the longest waiting first, so teachers
-- don't scroll looking for it. Unknown values fall back to the defaults. Access checks unchanged.
-- The summary counts still cover the whole quiz/assignment (not the filter).

-- ---------------------------------------------------------------------------
-- Quiz results (one row per attempt, plus one "not started" row per student with no attempt)
drop function if exists public.assessment_results_overview(uuid, integer, integer, text);
create function public.assessment_results_overview(p_assessment uuid, p_limit integer default null, p_offset integer default 0, p_search text default null,
  p_show text default 'all', p_sort text default 'marking')
returns table (attempt_id uuid, user_id uuid, learner_name text, attempt_no integer, status text, started_at timestamptz, submitted_at timestamptz,
               score numeric, max_score numeric, percentage numeric, passed boolean, pending_manual boolean, not_counted boolean, allowed_attempts integer,
               flags integer, leaves integer, offline_minutes integer, auto_reason text, raw_score numeric, penalties jsonb,
               total_count bigint, submitted_count bigint, marking_count bigint, average_pct numeric)
language plpgsql stable security definer set search_path = '' as $$
#variable_conflict use_column
declare v_a public.assessments;
  v_q text := nullif(btrim(left(coalesce(p_search, ''), 100)), '');
  v_show text := case when p_show in ('marking', 'submitted', 'unfinished', 'flagged') then p_show else 'all' end;
  v_sort text := case when p_sort in ('name', 'latest', 'score_high', 'score_low') then p_sort else 'marking' end;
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
    -- The filter keeps attempts (so "Needs marking" shows only the attempts to mark), then students are paged.
    hit as (select b.* from base b
            where (v_q is null or b.nm ilike '%' || replace(replace(replace(v_q, '\', '\\'), '%', '\%'), '_', '\_') || '%')
              and case v_show
                when 'marking' then coalesce(b.pm, false) and not b.nc
                when 'submitted' then b.aid is not null and b.st not in ('in_progress', 'void')
                when 'unfinished' then b.st in ('not_started', 'in_progress')
                when 'flagged' then b.fl > 0
                else true end),
    per as (
      select h.uid, min(h.nm) as nm,
             bool_or(coalesce(h.pm, false) and not h.nc) as waiting,
             min(h.submitted) filter (where coalesce(h.pm, false) and not h.nc) as waiting_since,
             bool_or(h.submitted is null) as unfinished, max(h.submitted) as latest,
             max(h.pc) filter (where h.aid is not null and h.st not in ('in_progress', 'void') and not h.nc) as best
      from hit h group by h.uid
    ),
    -- Default: students with answers to mark first, the longest waiting first; then unfinished; then the latest submission.
    students as (
      select p.uid, count(*) over () as total, row_number() over (order by
               case when v_sort = 'marking' then p.waiting end desc nulls last,
               case when v_sort = 'marking' then p.waiting_since end asc nulls last,
               case when v_sort = 'marking' then p.unfinished end desc nulls last,
               case when v_sort in ('marking', 'latest') then p.latest end desc nulls last,
               case when v_sort = 'score_high' then p.best end desc nulls last,
               case when v_sort = 'score_low' then p.best end asc nulls last,
               p.nm, p.uid) as rn
      from per p
    )
    select h.aid, h.uid, h.nm, h.ano, h.st, h.started, h.submitted, h.sc, h.mx, h.pc, h.ps, h.pm, h.nc, h.allowed, h.fl, h.lv, h.offm, h.ar, h.raw, h.pen,
      s.total, sm.subm, sm.marking, sm.avg_pc
    from hit h join students s on s.uid = h.uid cross join summ sm
    where p_limit is null or (s.rn > greatest(coalesce(p_offset, 0), 0) and s.rn <= greatest(coalesce(p_offset, 0), 0) + least(p_limit, 500))
    order by s.rn, h.ano desc;
end $$;
revoke execute on function public.assessment_results_overview(uuid, integer, integer, text, text, text) from public, anon;
grant execute on function public.assessment_results_overview(uuid, integer, integer, text, text, text) to authenticated;

-- ---------------------------------------------------------------------------
-- Assignment submissions (one row per student)
drop function if exists public.assignment_submissions_overview(uuid, integer, integer, text);
create function public.assignment_submissions_overview(p_assignment uuid, p_limit integer default null, p_offset integer default 0, p_search text default null,
  p_show text default 'all', p_sort text default 'to_mark')
returns table (user_id uuid, learner_name text, submission_id uuid, status text, submitted_at timestamptz, is_late boolean,
               score numeric, graded_at timestamptz, file_count bigint,
               total_count bigint, submitted_count bigint, graded_count bigint, missing_count bigint, late_count bigint)
language plpgsql stable security definer set search_path = '' as $$
#variable_conflict use_column
declare v_a public.assignments;
  v_q text := nullif(btrim(left(coalesce(p_search, ''), 100)), '');
  v_show text := case when p_show in ('to_mark', 'graded', 'missing', 'late', 'returned') then p_show else 'all' end;
  v_sort text := case when p_sort in ('name', 'latest', 'score_high', 'score_low') then p_sort else 'to_mark' end;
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
            where (v_q is null or b.nm ilike '%' || replace(replace(replace(v_q, '\', '\\'), '%', '\%'), '_', '\_') || '%')
              and case v_show
                when 'to_mark' then b.st = 'submitted'
                when 'graded' then b.st = 'graded'
                when 'missing' then b.st in ('missing', 'draft')
                when 'late' then b.late
                when 'returned' then b.st = 'returned'
                else true end)
    select h.uid, h.nm, h.sid, h.st, h.sub, h.late, h.sc, h.gat, h.files, h.total, sm.subm, sm.graded, sm.missing, sm.late
    from hit h cross join summ sm
    -- Default: work to mark first, the longest waiting first.
    order by case when v_sort = 'to_mark' then h.st = 'submitted' end desc nulls last,
             case when v_sort = 'to_mark' and h.st = 'submitted' then h.sub end asc nulls last,
             case when v_sort = 'latest' then h.sub end desc nulls last,
             case when v_sort = 'score_high' then h.sc end desc nulls last,
             case when v_sort = 'score_low' then h.sc end asc nulls last,
             h.nm, h.uid
    limit least(coalesce(p_limit, 5000), 5000) offset greatest(coalesce(p_offset, 0), 0);
end $$;
revoke execute on function public.assignment_submissions_overview(uuid, integer, integer, text, text, text) from public, anon;
grant execute on function public.assignment_submissions_overview(uuid, integer, integer, text, text, text) to authenticated;
