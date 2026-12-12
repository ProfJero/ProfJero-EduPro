-- 2.6 polish: the Results list shows network drops in seconds when under a minute ("12 s offline"),
-- so it needs the seconds, not minutes rounded up. Same function as 20261208001300 (marking filters)
-- with offline_minutes replaced by offline_seconds. Access checks and everything else unchanged.

drop function if exists public.assessment_results_overview(uuid, integer, integer, text, text, text);
create function public.assessment_results_overview(p_assessment uuid, p_limit integer default null, p_offset integer default 0, p_search text default null,
  p_show text default 'all', p_sort text default 'marking')
returns table (attempt_id uuid, user_id uuid, learner_name text, attempt_no integer, status text, started_at timestamptz, submitted_at timestamptz,
               score numeric, max_score numeric, percentage numeric, passed boolean, pending_manual boolean, not_counted boolean, allowed_attempts integer,
               flags integer, leaves integer, offline_seconds integer, auto_reason text, raw_score numeric, penalties jsonb,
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
        coalesce(ev.flags, 0), coalesce(ev.leaves, 0), coalesce(ev.offline_seconds, 0), t.auto_reason,
        coalesce(r.raw_score, (t.not_counted_result ->> 'raw_score')::numeric),
        (select jsonb_agg(jsonb_build_object('id', p.id, 'kind', p.kind, 'marks', p.marks, 'text', private.penalty_text(p.kind, p.marks)) order by p.created_at)
         from public.attempt_penalties p where p.attempt_id = t.id and p.undone_at is null)
      from public.assessment_attempts t left join public.assessment_results r on r.attempt_id = t.id
      left join lateral (
        select (count(*) filter (where e.counts))::integer as flags,
               (count(*) filter (where e.counts and e.type in ('left', 'fullscreen_exit')))::integer as leaves,
               coalesce(sum(e.seconds) filter (where e.type = 'offline'), 0)::integer as offline_seconds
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

