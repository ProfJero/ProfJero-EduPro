-- Phase 2.4 · Revision from mistakes, behind features.revision (off by default).
--  * Wrong (or part-right) auto-marked answers become revision items: from quizzes, tests, exams and practice
--    (when the assessment's "Use wrong answers for revision" is on: by default on, except for exams) and from
--    daily challenges.
--  * Protecting assessments: questions are only collected once the assessment is closed for everyone: its close
--    time and every extended deadline from extra attempts have passed and nobody has an attempt still running.
--    An assessment with no close time never feeds revision. Results must be visible to the student, and the
--    teacher must show correct answers. Daily challenge questions are collected after the challenge closes.
--  * And when served: a question is held back while it is in any assessment that is not closed for everyone
--    (including one a teacher re-opened with extra attempts, or a later quiz reusing the bank question) or in a
--    daily challenge that has not closed yet. The answer is checked on the server and only given after an attempt.
--  * Spacing: right -> back after 1, 2, 4, 8, 16 days; right at 16 -> learned and removed; wrong -> tomorrow.
--    At most limits.revision.daily a day (10) and limits.revision.max_items per student (300).
--  * Practice only: never in marks, the gradebook or XP. Only the student can read their items.
--  * Collected in the existing 5-minute job; Home's count comes with the daily challenge request.
-- Stored settings and switches are not touched.

insert into public.platform_settings (key, value, is_public, description) values
  ('features.revision', 'false'::jsonb, true, 'Phase 2.4 · Revision from mistakes: wrong answers come back for practice, spaced 1, 2, 4, 8, 16 days')
on conflict (key) do nothing;

do $do$
declare d jsonb := private.limit_defaults();
begin
  d := d || '{"revision": {"enabled": true, "daily": 10, "max_items": 300}}'::jsonb;
  execute format($f$create or replace function private.limit_defaults()
    returns jsonb language sql immutable set search_path = '' as $b$ select %L::jsonb $b$$f$, d::text);
end $do$;
insert into public.platform_settings (key, value, is_public, description)
values ('limits.revision', '{}'::jsonb, true, 'Usage limits & switch (empty = defaults)')
on conflict (key) do nothing;

-- Teacher's choice per assessment; null = the default (on, except for exams).
alter table public.assessments add column if not exists use_for_revision boolean;

create table public.revision_items (
  user_id uuid not null references auth.users (id) on delete cascade,
  question_id uuid not null references public.questions (id) on delete cascade,
  source text not null check (source in ('assessment', 'challenge')),
  source_id uuid not null,
  interval_days smallint not null default 0 check (interval_days in (0, 1, 2, 4, 8, 16)),
  due_on date not null,
  last_seen_on date,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (user_id, question_id)
);
create index revision_items_due_idx on public.revision_items (user_id, due_on);
alter table public.revision_items enable row level security;
create policy revision_items_own on public.revision_items for select to authenticated using (user_id = (select auth.uid()));
revoke all on public.revision_items from anon, authenticated;
grant select on public.revision_items to authenticated;

-- Which (assessment or challenge, student) pairs have been collected, so each is looked at once.
create table private.revision_collected (
  source text not null,
  source_id uuid not null,
  user_id uuid not null references auth.users (id) on delete cascade,
  collected_at timestamptz not null default now(),
  primary key (source, source_id, user_id)
);

create or replace function private.auto_marked(p_type public.question_type)
returns boolean language sql immutable set search_path = '' as $$
  select p_type in ('multiple_choice', 'multiple_select', 'true_false', 'fill_blank', 'matching', 'ordering');
$$;

-- Closed for everyone: close time passed, every extended deadline passed, no attempt still running.
create or replace function private.assessment_closed_for_all(p_assessment uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.assessments a
     where a.id = p_assessment and a.closes_at is not null and a.closes_at <= now()
       and coalesce((select max(g.new_close_at) from public.attempt_grants g where g.assessment_id = a.id), a.closes_at) <= now()
       and not exists (select 1 from public.assessment_attempts t
                        where t.assessment_id = a.id and t.status = 'in_progress' and (t.deadline_at is null or t.deadline_at > now())));
$$;

-- A question whose answer must not be shown yet: it is in an assessment not closed for everyone, or in a
-- daily challenge that has not closed (including ones scheduled for later days).
create or replace function private.question_in_use(p_question uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.assessment_questions aq join public.assessments a on a.id = aq.assessment_id
                  where aq.question_id = p_question and a.status <> 'archived' and not private.assessment_closed_for_all(a.id))
      or exists (select 1 from public.daily_challenges c where p_question = any (c.question_ids) and c.closes_at > now());
$$;

-- Adds (or resets) one item, within the per-student cap.
create or replace function private.revision_add(p_user uuid, p_question uuid, p_source text, p_source_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if exists (select 1 from public.revision_items where user_id = p_user and question_id = p_question) then
    update public.revision_items set interval_days = 0, due_on = private.accra_today(), source = p_source, source_id = p_source_id, updated_at = now()
     where user_id = p_user and question_id = p_question;
  elsif (select count(*) from public.revision_items where user_id = p_user) < coalesce(private.limit_value('revision', 'max_items'), 300) then
    insert into public.revision_items (user_id, question_id, source, source_id, due_on) values (p_user, p_question, p_source, p_source_id, private.accra_today());
  end if;
end $$;

-- 5-minute job: collect newly eligible mistakes. Returns how many (source, student) pairs were looked at.
create or replace function private.revision_tick(p_max integer default 200)
returns integer language plpgsql security definer set search_path = '' as $$
declare r record; q record; n integer := 0;
begin
  if not private.feature_enabled('revision') or not private.feature_on('revision') then return 0; end if;
  -- Assessments: closed for everyone, results visible, answers shown, revision allowed.
  for r in
    select distinct t.assessment_id, t.user_id
      from public.assessment_attempts t join public.assessments a on a.id = t.assessment_id
     where t.status in ('submitted', 'graded') and not coalesce(t.not_counted, false)
       and coalesce(a.use_for_revision, a.kind <> 'exam') and a.show_correct_answers
       and a.closes_at is not null and a.closes_at <= now() and a.closes_at > now() - interval '120 days'
       and not exists (select 1 from private.revision_collected c where c.source = 'assessment' and c.source_id = t.assessment_id and c.user_id = t.user_id)
       and private.assessment_closed_for_all(a.id) and private.results_released(a.id)
     limit p_max
  loop
    -- a question is a mistake if no counted attempt got it right
    for q in
      select aq.question_id from public.assessment_questions aq join public.questions qq on qq.id = aq.question_id
       where aq.assessment_id = r.assessment_id and private.auto_marked(qq.type)
         and not exists (select 1 from public.attempt_answers x join public.assessment_attempts t on t.id = x.attempt_id
                          where t.assessment_id = r.assessment_id and t.user_id = r.user_id and t.status in ('submitted', 'graded')
                            and not coalesce(t.not_counted, false) and x.question_id = aq.question_id and coalesce(x.is_correct, false))
    loop
      perform private.revision_add(r.user_id, q.question_id, 'assessment', r.assessment_id);
    end loop;
    insert into private.revision_collected (source, source_id, user_id) values ('assessment', r.assessment_id, r.user_id) on conflict do nothing;
    n := n + 1;
  end loop;
  -- Daily challenges: after the challenge has closed.
  for r in
    select a.challenge_id, a.user_id, a.answers, c.question_ids
      from public.daily_challenge_attempts a join public.daily_challenges c on c.id = a.challenge_id
     where a.submitted_at is not null and c.closes_at <= now() and c.closes_at > now() - interval '30 days'
       and not exists (select 1 from private.revision_collected k where k.source = 'challenge' and k.source_id = a.challenge_id and k.user_id = a.user_id)
     limit p_max
  loop
    for q in
      select qq.id from unnest(r.question_ids) x(qid) join public.questions qq on qq.id = x.qid
        left join public.question_answer_keys k on k.question_id = qq.id
       where private.auto_marked(qq.type)
         and not coalesce((select g.correct from private.grade_response(qq.type, r.answers -> qq.id::text, coalesce(k.answer, '{}'::jsonb), qq.marks) g), false)
    loop
      perform private.revision_add(r.user_id, q.id, 'challenge', r.challenge_id);
    end loop;
    insert into private.revision_collected (source, source_id, user_id) values ('challenge', r.challenge_id, r.user_id) on conflict do nothing;
    n := n + 1;
  end loop;
  return n;
end $$;

-- Due today for the signed-in student, without questions still in use.
create or replace function private.revision_due_ids(p_user uuid)
returns setof uuid language sql stable security definer set search_path = '' as $$
  select i.question_id from public.revision_items i
   where i.user_id = p_user and i.due_on <= private.accra_today() and not private.question_in_use(i.question_id)
   order by i.due_on, i.interval_days, i.created_at
   limit coalesce(private.limit_value('revision', 'daily'), 10)::integer;
$$;

create or replace function private.require_revision()
returns uuid language plpgsql stable security definer set search_path = '' as $$
begin
  if auth.uid() is null then raise exception 'Please sign in' using errcode = '42501'; end if;
  if not private.feature_enabled('revision') then raise exception 'Revision is not available yet' using errcode = '42501'; end if;
  return auth.uid();
end $$;

-- Today's questions, without answers.
create or replace function public.revision_today()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_uid uuid := private.require_revision();
begin
  return jsonb_build_object('total', (select count(*) from public.revision_items where user_id = v_uid),
    'questions', coalesce((select jsonb_agg(jsonb_build_object('id', q.id, 'type', q.type, 'prompt', q.prompt, 'data', q.data,
        'step', i.interval_days, 'source', i.source,
        'options', coalesce((select jsonb_agg(jsonb_build_object('id', o.id, 'label', o.label) order by o.position) from public.question_options o where o.question_id = q.id), '[]'::jsonb))
      order by d.ord)
      from private.revision_due_ids(v_uid) with ordinality d(qid, ord)
      join public.questions q on q.id = d.qid
      join public.revision_items i on i.user_id = v_uid and i.question_id = q.id), '[]'::jsonb));
end $$;

-- Answer one: checked on the server; the answer and explanation come back only now. Only due, free questions.
create or replace function public.revision_answer(p_question uuid, p_response jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := private.require_revision(); v_i public.revision_items; q public.questions; v_key jsonb; g record; v_next smallint; v_done boolean := false;
begin
  if p_response is null or jsonb_typeof(p_response) <> 'object' or pg_column_size(p_response) > 10000 then raise exception 'Answer is too long' using errcode = '22023'; end if;
  select * into v_i from public.revision_items where user_id = v_uid and question_id = p_question for update;
  if v_i.question_id is null or v_i.due_on > private.accra_today() then raise exception 'This question is not due for revision' using errcode = '42501'; end if;
  if private.question_in_use(p_question) then raise exception 'This question is in a quiz that is still open. It will come back later.' using errcode = '42501'; end if;
  select * into q from public.questions where id = p_question;
  select k.answer into v_key from public.question_answer_keys k where k.question_id = p_question;
  select * into g from private.grade_response(q.type, p_response, coalesce(v_key, '{}'::jsonb), q.marks);
  if coalesce(g.correct, false) then
    if v_i.interval_days >= 16 then v_done := true;
    else v_next := case v_i.interval_days when 0 then 1 else v_i.interval_days * 2 end; end if;
  else
    v_next := 1;
  end if;
  if v_done then
    delete from public.revision_items where user_id = v_uid and question_id = p_question;
  else
    update public.revision_items set interval_days = v_next, due_on = private.accra_today() + v_next, last_seen_on = private.accra_today(), updated_at = now()
     where user_id = v_uid and question_id = p_question;
  end if;
  return jsonb_build_object('correct', coalesce(g.correct, false), 'answer', v_key, 'explanation', q.explanation,
    'learned', v_done, 'next_in_days', v_next);
end $$;

-- Home: the revision count rides on the daily challenge request.
create or replace function public.my_daily_challenges()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_uid uuid := auth.uid(); v jsonb;
begin
  if v_uid is null then return jsonb_build_object('enabled', false); end if;
  if not private.feature_enabled('daily_challenges') then
    v := jsonb_build_object('enabled', false);
  else
    v := jsonb_build_object('enabled', true, 'streak', private.challenge_streak(v_uid),
      'today', coalesce((select jsonb_agg(jsonb_build_object(
          'id', c.id, 'title', c.title, 'class_id', c.class_id, 'class_name', k.name,
          'opens_at', c.opens_at, 'closes_at', c.closes_at, 'questions', cardinality(c.question_ids),
          'open', now() between c.opens_at and c.closes_at,
          'done', a.submitted_at is not null, 'correct', a.correct, 'total', a.total
        ) order by c.opens_at)
        from public.daily_challenges c
        join public.class_enrolments e on e.class_id = c.class_id and e.user_id = v_uid and e.status = 'active'
        join public.school_classes k on k.id = c.class_id
        left join public.daily_challenge_attempts a on a.challenge_id = c.id and a.user_id = v_uid
        where c.day = private.accra_today() and private.is_class_student(c.class_id)), '[]'::jsonb));
  end if;
  if private.feature_enabled('revision') then
    v := v || jsonb_build_object('revision_due', (select count(*) from private.revision_due_ids(v_uid)));
  end if;
  return v;
end $$;

revoke execute on function private.auto_marked(public.question_type), private.assessment_closed_for_all(uuid), private.question_in_use(uuid),
  private.revision_add(uuid, uuid, text, uuid), private.revision_tick(integer), private.revision_due_ids(uuid), private.require_revision() from public, anon, authenticated;
revoke execute on function public.revision_today(), public.revision_answer(uuid, jsonb) from public, anon;
grant execute on function public.revision_today(), public.revision_answer(uuid, jsonb) to authenticated;

-- The existing 5-minute job also collects revision items (no new schedule).
do $$ begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('profjero-edu-scheduled-posts', '*/5 * * * *',
      'select private.publish_scheduled(); select private.challenge_tick(); select private.timetable_tick(); select private.push_release(); select private.revision_tick()');
  end if;
exception when others then raise notice 'revision job not scheduled: %', sqlerrm;
end $$;
