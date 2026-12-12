-- 2.1 fix (with 2.4): at hand-in a student sees their score and which questions were right or wrong, but the
-- correct answers and explanations are only sent once the challenge has closed for the class (21:00 by default).
-- Enforced here, so they never reach the phone earlier. Stored settings and switches are not touched.

create or replace function public.daily_challenge_result(p_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_uid uuid := auth.uid(); c public.daily_challenges; a public.daily_challenge_attempts; v_open boolean;
begin
  select * into c from public.daily_challenges where id = p_id;
  select * into a from public.daily_challenge_attempts where challenge_id = p_id and user_id = v_uid;
  if c.id is null or a.submitted_at is null then raise exception 'Not handed in yet' using errcode = '42501'; end if;
  v_open := now() >= c.closes_at;
  return jsonb_build_object('id', c.id, 'title', c.title, 'class_id', c.class_id, 'submitted', true,
    'correct', a.correct, 'total', a.total, 'points', a.points, 'streak', private.challenge_streak(v_uid),
    'answers_open', v_open, 'answers_open_at', c.closes_at,
    'questions', (select jsonb_agg(jsonb_build_object('id', q.id, 'type', q.type, 'prompt', q.prompt, 'data', q.data,
        'explanation', case when v_open then q.explanation end,
        'answer', case when v_open then k.answer end,
        'response', a.answers -> q.id::text,
        'correct', coalesce((select g.correct from private.grade_response(q.type, a.answers -> q.id::text, coalesce(k.answer, '{}'::jsonb), q.marks) g), false),
        'options', coalesce((select jsonb_agg(jsonb_build_object('id', o.id, 'label', o.label) order by o.position) from public.question_options o where o.question_id = q.id), '[]'::jsonb))
      order by x.ord)
      from unnest(c.question_ids) with ordinality x(qid, ord) join public.questions q on q.id = x.qid
      left join public.question_answer_keys k on k.question_id = q.id));
end $$;
