-- 2.4 change: a daily challenge holds a question back from Revise only while that challenge is open right now.
-- A challenge booked for a later day no longer holds it (its answers are already visible to the class after each
-- earlier challenge closes). Quizzes, tests and exams keep the full rule: held until closed for everyone.
create or replace function private.question_in_use(p_question uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.assessment_questions aq join public.assessments a on a.id = aq.assessment_id
                  where aq.question_id = p_question and a.status <> 'archived' and not private.assessment_closed_for_all(a.id))
      or exists (select 1 from public.daily_challenges c
                  where p_question = any (c.question_ids) and c.opens_at <= now() and c.closes_at > now());
$$;
revoke execute on function private.question_in_use(uuid) from public, anon, authenticated;
