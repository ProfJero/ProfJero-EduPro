-- Phase 1.8e · Quiz pages for "All at once" quizzes, behind features.quiz_pages (off by default).
-- * assessments.questions_per_page: 1, 5 (default), 10 or 0 (= all on one page). The teacher chooses it.
-- * get_attempt tells the student's phone the page size only while the switch is on; otherwise the
--   quiz screen is unchanged (one question per screen). One question at a time (1.8b) ignores it.
-- * "Mark for review" is kept on the student's phone: nothing new is stored on the server.

insert into public.platform_settings (key, value, is_public, description)
values ('features.quiz_pages', 'false'::jsonb, true, 'Phase 1.8e · Quiz pages: questions in pages, a question panel, Mark for review and a hand-in check')
on conflict (key) do nothing;

alter table public.assessments add column if not exists questions_per_page smallint not null default 5
  check (questions_per_page in (0, 1, 5, 10));

-- get_attempt: as in 1.8b, plus the page size while the switch is on.
create or replace function public.get_attempt(p_attempt uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v jsonb; v_t public.assessment_attempts; v_qs jsonb; v_pp smallint;
begin
  v := private.get_attempt_penalties(p_attempt);
  select * into v_t from public.assessment_attempts where id = p_attempt;
  if private.feature_enabled('quiz_pages') then
    select a.questions_per_page into v_pp from public.assessments a where a.id = v_t.assessment_id;
    v := jsonb_set(v, '{assessment}', (v -> 'assessment') || jsonb_build_object('questions_per_page', v_pp));
  end if;
  if v_t.status = 'in_progress' and private.attempt_one_at_a_time(p_attempt) then
    v := v || jsonb_build_object('delivery', jsonb_build_object('mode', 'one_at_a_time',
      'feedback', coalesce((v_t.integrity ->> 'instant_feedback')::boolean, false),
      'current', v_t.current_q, 'total', cardinality(v_t.question_order), 'credit_seconds', v_t.offline_credit_seconds));
    if not coalesce((v ->> 'is_manager')::boolean, false) then
      select coalesce(jsonb_agg(x.q || coalesce(case when x.n <= v_t.current_q then
                jsonb_build_object('locked', true) || coalesce(private.instant_feedback(p_attempt, (x.q ->> 'id')::uuid), '{}'::jsonb) end, '{}'::jsonb)
             order by x.n), '[]'::jsonb)
      into v_qs
      from jsonb_array_elements(v -> 'questions') with ordinality x(q, n)
      where x.n <= v_t.current_q + 1;
      v := jsonb_set(v, '{questions}', v_qs);
    end if;
  end if;
  return v;
end $$;
revoke execute on function public.get_attempt(uuid) from public, anon;
grant execute on function public.get_attempt(uuid) to authenticated;

-- Duplicate keeps the page size.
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
    questions_per_page)
  values (v_title, v_a.instructions, v_a.kind, p_course, p_class, null, null, v_a.duration_minutes, v_a.pass_mark_pct,
    v_a.max_attempts, v_a.shuffle_questions, v_a.shuffle_options, v_a.results_visibility, v_a.show_correct_answers, false, 'draft', v_uid, v_a.weight, v_a.integrity,
    v_a.questions_per_page)
  returning id into v_new;

  insert into public.assessment_questions (assessment_id, question_id, position, marks_override)
  select v_new, q.question_id, q.position, q.marks_override from public.assessment_questions q where q.assessment_id = p_assessment;
  return v_new;
end $$;
revoke execute on function public.duplicate_assessment(uuid, uuid, uuid, text) from public, anon;
grant execute on function public.duplicate_assessment(uuid, uuid, uuid, text) to authenticated;
