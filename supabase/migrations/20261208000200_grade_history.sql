-- 1.1 Grade history (behind features.grade_history, off by default). No new table.
-- One read-only function returns the caller's own released results, newest first, 20 at a time
-- (keyset pagination), from all three sources: quizzes/tests, assignments and teacher score sheets.
-- Class averages are percentages and only shown when at least 5 learners have a mark, so a small
-- class's average can't reveal a classmate's score. Score sheets also need "show class statistics".

insert into public.platform_settings (key, value, is_public, description)
values ('features.grade_history', 'false'::jsonb, true, 'Phase 1.1 · Grade history: learners see every released result over time, with a chart')
on conflict (key) do nothing;

create or replace function public.my_grade_history(p_before timestamptz default null, p_before_key text default null, p_limit integer default 20)
returns table (row_key text, kind text, item_id uuid, title text, group_id uuid, group_name text,
               score numeric, max_score numeric, pct numeric, absent boolean, class_average numeric, graded_at timestamptz, link text)
language sql stable security definer set search_path = '' as $$
  with me as (select (select auth.uid()) as uid),
  allowed as (select (select uid from me) is not null and (private.feature_enabled('grade_history') or private.is_platform_admin()) as ok),
  -- Quizzes and tests: the best released attempt (same rule as My grades).
  best as (
    select distinct on (r.assessment_id) r.assessment_id, r.score, r.max_score, r.percentage, r.graded_at
    from public.assessment_results r
    where r.user_id = (select uid from me) and not r.pending_manual and private.results_released(r.assessment_id)
    order by r.assessment_id, r.percentage desc, r.graded_at desc
  ),
  items as (
    select 'assessment:' || a.id as row_key, 'assessment'::text as kind, a.id as item_id, a.title, coalesce(a.course_id, a.class_id) as group_id,
           coalesce(c.title, k.name) as group_name, b.score, b.max_score, b.percentage as pct, false as absent, b.graded_at, '/learn/assessments/' || a.id as link
    from best b join public.assessments a on a.id = b.assessment_id
    left join public.courses c on c.id = a.course_id left join public.school_classes k on k.id = a.class_id
    union all
    select 'assignment:' || s.id, 'assignment', s.id, s.title, coalesce(s.course_id, s.class_id), coalesce(c.title, k.name),
           g.score, s.max_marks, round(100 * g.score / nullif(s.max_marks, 0), 2), false, g.graded_at, '/learn/assignments/' || s.id
    from public.submission_grades g
    join public.assignment_submissions sb on sb.id = g.submission_id
    join public.assignments s on s.id = sb.assignment_id
    left join public.courses c on c.id = s.course_id left join public.school_classes k on k.id = s.class_id
    where sb.user_id = (select uid from me) and g.released
    union all
    select 'score:' || sh.id, 'score', sh.id, sh.title, sh.class_id, k.name,
           e.score, sh.max_score, round(100 * e.score / sh.max_score, 2), e.absent, sh.released_at, '/learn/scores'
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
  -- Averages are worked out only for the rows on this page.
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
    p.graded_at, p.link
  from page p
  order by p.graded_at desc, p.row_key desc;
$$;

revoke execute on function public.my_grade_history(timestamptz, text, integer) from public, anon;
grant execute on function public.my_grade_history(timestamptz, text, integer) to authenticated;
