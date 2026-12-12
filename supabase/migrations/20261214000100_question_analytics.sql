-- Phase 2.5 · Teacher question analytics, behind features.question_analytics (off by default).
--  * One call when the teacher opens the Questions view of an assessment's Results & marking tab. Nothing is
--    stored: no table, no job.
--  * Per question: how many students answered, how many got it right (percentage of those who answered), and how
--    many left it blank. Choice questions also list each option with how many students picked it and who.
--    Questions marked by hand show the average mark of the answers marked so far.
--  * Which attempt counts: the student's first attempt (default) or their best (highest percentage, earliest
--    on a tie). Attempts marked "not counted", void attempts and attempts still running are left out.
--  * Who can see it: whoever can manage the assessment (its course or class teacher, school admin, admin), the
--    same people who see Results & marking. Learners never can.
--  * Also returns whether the assessment is closed for everyone (the Revise rule) and the classes the caller may
--    schedule a daily challenge for, so the reteach list can offer "Add to a daily challenge" only after close.
-- Stored settings and switches are not touched.

insert into public.platform_settings (key, value, is_public, description) values
  ('features.question_analytics', 'false'::jsonb, true, 'Phase 2.5 · Question analytics: per-question results, option choices and a reteach list for teachers')
on conflict (key) do nothing;

create or replace function public.question_analytics(p_assessment uuid, p_mode text default 'first')
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_a public.assessments; v_mode text := case when p_mode = 'best' then 'best' else 'first' end; v_pick uuid[]; v_users uuid[]; v_n integer;
begin
  perform private.require_user();
  if not private.feature_enabled('question_analytics') then raise exception 'Question analytics is not available yet' using errcode = '42501'; end if;
  if not private.can_manage_assessment(p_assessment) then raise exception 'Not allowed' using errcode = '42501'; end if;
  select * into v_a from public.assessments where id = p_assessment;

  -- One attempt per student: first (lowest attempt number) or best (highest percentage, earliest on a tie).
  select coalesce(array_agg(x.id), '{}'), count(*) into v_pick, v_n from (
    select distinct on (t.user_id) t.id
      from public.assessment_attempts t left join public.assessment_results r on r.attempt_id = t.id
     where t.assessment_id = p_assessment and t.status in ('submitted', 'graded') and not coalesce(t.not_counted, false)
     order by t.user_id, case when v_mode = 'best' then -coalesce(r.percentage, 0) else 0 end, t.attempt_no) x;

  return jsonb_build_object(
    'mode', v_mode,
    'students', v_n,
    'closed_for_all', private.assessment_closed_for_all(p_assessment),
    'classes', coalesce((select jsonb_agg(jsonb_build_object('id', c.id, 'name', c.name) order by c.name)
        from public.school_classes c
       where (c.id = v_a.class_id or (v_a.course_id is not null and c.id in (select cc.class_id from public.class_courses cc where cc.course_id = v_a.course_id)))
         and private.can_manage_class(c.id)), '[]'::jsonb),
    'questions', coalesce((select jsonb_agg(x order by (x ->> 'position')::integer, x ->> 'id') from (
      select jsonb_build_object(
        'id', q.id, 'position', aq.position, 'type', q.type, 'prompt', left(q.prompt, 300),
        'marks', coalesce(aq.marks_override, q.marks),
        'auto', private.challenge_question_ok(q.id),
        'answered', s.answered, 'blank', v_n - s.answered, 'correct', s.correct, 'to_mark', s.to_mark,
        'pct', case when s.answered - s.to_mark > 0 then round(100.0 * s.correct / (s.answered - s.to_mark)) end,
        'avg_mark_pct', case when s.marked > 0 and coalesce(aq.marks_override, q.marks) > 0
                             then round(100.0 * s.mark_sum / (s.marked * coalesce(aq.marks_override, q.marks))) end,
        'manual', s.manual > 0,
        'options', case when q.type in ('multiple_choice', 'true_false', 'multiple_select') then (
          select coalesce(jsonb_agg(jsonb_build_object(
              'id', o.id, 'label', left(o.label, 200),
              'correct', o.id::text in (select jsonb_array_elements_text(coalesce(k.answer -> 'correct', '[]'))),
              'count', coalesce(oc.n, 0), 'names', coalesce(oc.names, '[]'::jsonb)) order by o.position), '[]'::jsonb)
            from public.question_options o
            left join lateral (
              select count(*) as n, jsonb_agg(nm order by nm) as names from (
                select private.display_name(t.user_id) as nm
                  from public.attempt_answers aa join public.assessment_attempts t on t.id = aa.attempt_id
                 where aa.attempt_id = any (v_pick) and aa.question_id = q.id
                   and ((aa.response ->> 'option_id') = o.id::text or coalesce(aa.response -> 'option_ids', '[]'::jsonb) ? o.id::text)) z
            ) oc on true
           where o.question_id = q.id) end
      ) x
      from public.assessment_questions aq
      join public.questions q on q.id = aq.question_id
      left join public.question_answer_keys k on k.question_id = q.id
      cross join lateral (
        select count(*) filter (where aa.response <> '{}'::jsonb)::integer as answered,
               count(*) filter (where aa.is_correct and aa.response <> '{}'::jsonb)::integer as correct,
               count(*) filter (where aa.needs_manual and aa.awarded_marks is null and aa.response <> '{}'::jsonb)::integer as to_mark,
               count(*) filter (where aa.needs_manual)::integer as manual,
               count(*) filter (where aa.needs_manual and aa.awarded_marks is not null and aa.response <> '{}'::jsonb)::integer as marked,
               coalesce(sum(aa.awarded_marks) filter (where aa.needs_manual and aa.awarded_marks is not null and aa.response <> '{}'::jsonb), 0) as mark_sum
          from public.attempt_answers aa
         where aa.attempt_id = any (v_pick) and aa.question_id = q.id
      ) s
      where aq.assessment_id = p_assessment) t), '[]'::jsonb)
  );
end $$;
revoke execute on function public.question_analytics(uuid, text) from public, anon;
grant execute on function public.question_analytics(uuid, text) to authenticated;
