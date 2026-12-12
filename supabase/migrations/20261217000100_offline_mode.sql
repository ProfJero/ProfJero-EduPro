-- Phase 3.1 · Offline mode, behind features.offline_mode (off by default).
--  * Downloads (lessons, courses, phone-sized images) live in the phone's Cache Storage: nothing is stored here.
--    limits.offline.max_mb (50) caps what one phone keeps; the app removes the oldest downloads first.
--  * Practice quizzes a teacher marks "Can be answered offline" (assessments.offline_ok). Only untimed practice
--    quizzes that are not one-question-at-a-time and not mocks can have it: anything else is forced off here.
--    Answers wait on the phone and use the normal save_progress / submit_attempt calls when back online.
--  * Daily challenges answered offline count only if they reach the server before the challenge closes.
--    Later they are kept as practice (daily_challenge_attempts.late): no points, no XP, no board place, no streak.
--  * Notes edited offline: save_note_synced() saves with a conflict check. If the note changed elsewhere since the
--    phone's copy, the newest edit wins and the other version is kept as "(conflict copy)".
-- Stored settings and switches are not touched.

insert into public.platform_settings (key, value, is_public, description) values
  ('features.offline_mode', 'false'::jsonb, true, 'Phase 3.1 · Offline mode: downloads, offline practice and challenges, offline notes')
on conflict (key) do nothing;

do $do$
declare d jsonb := private.limit_defaults();
begin
  d := d || '{"offline": {"enabled": true, "max_mb": 50}}'::jsonb;
  execute format($f$create or replace function private.limit_defaults()
    returns jsonb language sql immutable set search_path = '' as $b$ select %L::jsonb $b$$f$, d::text);
end $do$;
insert into public.platform_settings (key, value, is_public, description)
values ('limits.offline', '{}'::jsonb, true, 'Usage limits & switch (empty = defaults)')
on conflict (key) do nothing;

-- ---------------------------------------------------------------------------
-- Practice quizzes that can be answered offline
-- ---------------------------------------------------------------------------
alter table public.assessments add column if not exists offline_ok boolean not null default false;

create or replace function private.offline_ok_eligible(a public.assessments)
returns boolean language sql immutable set search_path = '' as $$
  select a.kind = 'practice' and a.duration_minutes is null and not coalesce(a.mock, false)
     and coalesce(a.integrity ->> 'delivery', 'all_at_once') <> 'one_at_a_time';
$$;

create or replace function private.trg_assessment_offline_ok()
returns trigger language plpgsql set search_path = '' as $$
begin
  -- Timed quizzes, tests, exams, mocks and one-at-a-time quizzes stay online only, whatever was sent.
  if new.offline_ok and not private.offline_ok_eligible(new) then new.offline_ok := false; end if;
  return new;
end $$;
drop trigger if exists assessments_offline_ok on public.assessments;
create trigger assessments_offline_ok before insert or update on public.assessments
  for each row execute function private.trg_assessment_offline_ok();

-- On by default for the untimed practice quizzes that already exist (only used while the switch is on).
update public.assessments a set offline_ok = true where not a.offline_ok and private.offline_ok_eligible(a);
-- New ones: on by default; the trigger turns it off for anything timed, a test, exam, mock or one-at-a-time quiz.
alter table public.assessments alter column offline_ok set default true;

-- ---------------------------------------------------------------------------
-- Daily challenges handed in offline
-- ---------------------------------------------------------------------------
alter table public.daily_challenge_attempts add column if not exists late boolean not null default false;

drop function if exists public.submit_daily_challenge(uuid, jsonb);
create or replace function public.submit_daily_challenge(p_id uuid, p_answers jsonb, p_offline boolean default false)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := auth.uid(); c public.daily_challenges; v_correct integer := 0; v_total integer := 0; v_q uuid; g record; v_key jsonb;
        v_type public.question_type; v_marks numeric; v_late boolean := false;
begin
  perform private.require_challenges();
  if p_answers is null or jsonb_typeof(p_answers) <> 'object' or pg_column_size(p_answers) > 20000 then raise exception 'Answers are too long' using errcode = '22023'; end if;
  select * into c from public.daily_challenges where id = p_id;
  if c.id is null or not private.is_class_student(c.class_id) then raise exception 'This challenge is not for your class' using errcode = '42501'; end if;
  if not exists (select 1 from public.daily_challenge_attempts where challenge_id = p_id and user_id = v_uid and submitted_at is null) then
    if exists (select 1 from public.daily_challenge_attempts where challenge_id = p_id and user_id = v_uid) then return public.daily_challenge_result(p_id); end if;
    raise exception 'Start the challenge first' using errcode = '22023';
  end if;
  if now() > c.closes_at + interval '2 minutes' then
    -- 3.1: answered offline but it reached us after the close. The phone's clock can't be trusted, so it is kept
    -- as practice only: no points, no XP, no board place, no streak.
    if coalesce(p_offline, false) and private.feature_enabled('offline_mode') then v_late := true;
    else raise exception 'This challenge has closed' using errcode = '22023'; end if;
  end if;
  foreach v_q in array c.question_ids loop
    v_total := v_total + 1;
    select q.type, q.marks, k.answer into v_type, v_marks, v_key from public.questions q left join public.question_answer_keys k on k.question_id = q.id where q.id = v_q;
    if v_type is null then continue; end if;
    select * into g from private.grade_response(v_type, p_answers -> v_q::text, coalesce(v_key, '{}'::jsonb), coalesce(v_marks, 1));
    if coalesce(g.correct, false) then v_correct := v_correct + 1; end if;
  end loop;
  update public.daily_challenge_attempts
     set submitted_at = now(), correct = v_correct, total = v_total, late = v_late,
         points = case when v_late then 0 else v_correct * 10 + case when v_correct = v_total then 5 else 0 end end,
         answers = p_answers
   where challenge_id = p_id and user_id = v_uid;
  return public.daily_challenge_result(p_id);
end $$;
revoke execute on function public.submit_daily_challenge(uuid, jsonb, boolean) from public, anon;
grant execute on function public.submit_daily_challenge(uuid, jsonb, boolean) to authenticated;

-- The result says when it arrived after the close (answers already open then).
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
    'late', a.late, 'answers_open', v_open, 'answers_open_at', c.closes_at,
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

-- Late (offline, after the close) hand-ins are never counted for streaks...
create or replace function private.challenge_streak(p_user uuid)
returns integer language plpgsql stable security definer set search_path = '' as $$
declare v_days date[]; v_n integer := 0; v_d date := private.accra_today();
begin
  select array_agg(distinct c.day order by c.day desc) into v_days
    from public.daily_challenge_attempts a join public.daily_challenges c on c.id = a.challenge_id
   where a.user_id = p_user and a.submitted_at is not null and not a.late and c.day > v_d - 60;
  if v_days is null then return 0; end if;
  if not (v_d = any (v_days)) then v_d := v_d - 1; end if; -- today not done yet: the streak is still alive
  while v_d = any (v_days) loop v_n := v_n + 1; v_d := v_d - 1; end loop;
  return v_n;
end $$;

-- ...nor XP...
create or replace function private.trg_challenge_xp()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.late then return new; end if;
  perform private.award_xp(new.user_id, 'challenge', new.challenge_id);
  if new.total > 0 and new.correct = new.total then perform private.award_xp(new.user_id, 'challenge_perfect', new.challenge_id); end if;
  return new;
end $$;

-- ...nor the weekly board.
create or replace function public.challenge_leaderboard(p_class uuid, p_week date default null)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_uid uuid := auth.uid(); v_start date; v_manager boolean;
begin
  perform private.require_challenges();
  v_manager := private.can_manage_class(p_class);
  if not (v_manager or private.is_class_student(p_class)) then raise exception 'Not allowed' using errcode = '42501'; end if;
  v_start := date_trunc('week', coalesce(p_week, private.accra_today()))::date;
  return (
    with pts as (
      select a.user_id, sum(a.points)::integer as points, count(*)::integer as days, max(a.submitted_at) as last_at
        from public.daily_challenge_attempts a join public.daily_challenges c on c.id = a.challenge_id
       where c.class_id = p_class and c.day between v_start and v_start + 6 and a.submitted_at is not null and not a.late
         and exists (select 1 from public.class_enrolments e where e.class_id = p_class and e.user_id = a.user_id and e.status = 'active')
       group by a.user_id),
    ranked as (
      select p.*, rank() over (order by p.points desc) as rnk, row_number() over (order by p.points desc, p.last_at) as rn,
             coalesce(lp.hide_name, false) as hidden, pr.full_name
        from pts p left join public.learner_prefs lp on lp.user_id = p.user_id left join public.profiles pr on pr.id = p.user_id)
    select jsonb_build_object('week_start', v_start, 'players', (select count(*) from ranked),
      'top', coalesce((select jsonb_agg(jsonb_build_object('rank', r.rnk, 'points', r.points, 'days', r.days, 'me', r.user_id = v_uid,
            'name', case when r.user_id = v_uid then private.short_name(r.full_name) || ' (you)'
                         when r.hidden and not v_manager then 'Hidden name'
                         else private.short_name(r.full_name) end,
            'hidden', r.hidden) order by r.rn) from ranked r where r.rn <= 10), '[]'::jsonb),
      'me', (select jsonb_build_object('rank', r.rnk, 'points', r.points, 'days', r.days) from ranked r where r.user_id = v_uid),
      'hide_name', coalesce((select lp.hide_name from public.learner_prefs lp where lp.user_id = v_uid), false))
  );
end $$;

-- ---------------------------------------------------------------------------
-- Notes edited offline: save with a conflict check
-- ---------------------------------------------------------------------------
-- p_id null: a note started offline (created now). p_base: the updated_at of the copy the phone started from.
-- p_edited_at: when the student last typed (phone time; only used to decide which version is newer).
create or replace function public.save_note_synced(p_id uuid, p_base timestamptz, p_title text, p_body text, p_edited_at timestamptz,
  p_course uuid default null, p_lesson uuid default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := auth.uid(); n public.student_notes; v_id uuid; v_copy uuid; v_title text := btrim(coalesce(p_title, ''));
        v_copy_title text;
begin
  if v_uid is null then raise exception 'Please sign in again.' using errcode = '42501'; end if;
  if v_title = '' then v_title := 'Untitled note'; end if;
  if p_id is not null then
    select * into n from public.student_notes where id = p_id and owner_id = v_uid for update;
  end if;
  -- The guard trigger (student_notes_guard) checks the switch, ownership and the character limits for every write.
  if n.id is null then
    -- New, or deleted on another device meanwhile: keep the student's text as a note.
    insert into public.student_notes (owner_id, title, body, course_id, lesson_id)
      values (v_uid, left(v_title, 120), coalesce(p_body, ''), p_course, p_lesson) returning id into v_id;
    return jsonb_build_object('id', v_id, 'updated_at', (select updated_at from public.student_notes where id = v_id), 'conflict', false, 'restored', p_id is not null);
  end if;
  if p_base is null or n.updated_at <= p_base + interval '1 millisecond' then
    update public.student_notes set title = left(v_title, 120), body = coalesce(p_body, '') where id = n.id;
    return jsonb_build_object('id', n.id, 'updated_at', (select updated_at from public.student_notes where id = n.id), 'conflict', false);
  end if;
  -- Changed elsewhere since the phone's copy: newest edit wins, the other version is kept as a conflict copy.
  if coalesce(p_edited_at, now()) > n.updated_at then
    v_copy_title := left(n.title, 104) || ' (conflict copy)';
    insert into public.student_notes (owner_id, title, body, course_id, lesson_id)
      values (v_uid, v_copy_title, n.body, n.course_id, n.lesson_id) returning id into v_copy;
    update public.student_notes set title = left(v_title, 120), body = coalesce(p_body, '') where id = n.id;
    return jsonb_build_object('id', n.id, 'updated_at', (select updated_at from public.student_notes where id = n.id), 'conflict', true, 'kept', 'phone', 'copy_id', v_copy);
  end if;
  v_copy_title := left(v_title, 104) || ' (conflict copy)';
  insert into public.student_notes (owner_id, title, body, course_id, lesson_id)
    values (v_uid, v_copy_title, coalesce(p_body, ''), n.course_id, n.lesson_id) returning id into v_copy;
  return jsonb_build_object('id', n.id, 'updated_at', n.updated_at, 'conflict', true, 'kept', 'other', 'copy_id', v_copy);
end $$;
revoke execute on function public.save_note_synced(uuid, timestamptz, text, text, timestamptz, uuid, uuid) from public, anon;
grant execute on function public.save_note_synced(uuid, timestamptz, text, text, timestamptz, uuid, uuid) to authenticated;
