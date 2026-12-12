-- Phase 2.7 · Live class activities, behind features.live_activities (off by default).
--  * Quick question (choice, true/false or short answer), teacher-paced quiz (practice only, never in the
--    gradebook) and exit ticket (understanding 1–4, one teacher question, "What should we go over again?").
--  * The paced quiz only uses question-bank questions that are not in any quiz/test/exam still open for anyone
--    (or not yet open), nor in a daily challenge open right now: the same rule as Revise and the reteach list.
--  * Students never see each other's answers: only their own, and class totals after the teacher reveals.
--    Answers go to the server first; the server tells a teacher-only private Realtime channel (live:<id>:t).
--    Students hear about question changes on live:<id>. Nothing is broadcast from phones.
--  * Short answers and exit-ticket comments never go to the projector by themselves: the teacher can show one at a
--    time, always without the student's name.
--  * Every activity ends by itself after limits.live_activities.max_minutes (60). Quick-question answers are
--    removed by the existing nightly cleanup the day after, unless the teacher taps "Keep results".
-- Stored settings and switches are not touched.

insert into public.platform_settings (key, value, is_public, description) values
  ('features.live_activities', 'false'::jsonb, true, 'Phase 2.7 · Live class activities: quick question, teacher-paced quiz (practice only), exit ticket')
on conflict (key) do nothing;

do $do$
declare d jsonb := private.limit_defaults();
begin
  d := d || '{"live_activities": {"enabled": true, "max_minutes": 60}}'::jsonb;
  execute format($f$create or replace function private.limit_defaults()
    returns jsonb language sql immutable set search_path = '' as $b$ select %L::jsonb $b$$f$, d::text);
end $do$;
insert into public.platform_settings (key, value, is_public, description)
values ('limits.live_activities', '{}'::jsonb, true, 'Usage limits & switch (empty = defaults)')
on conflict (key) do nothing;

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------
create table public.live_activities (
  id uuid primary key default gen_random_uuid(),
  class_id uuid not null references public.school_classes (id) on delete cascade,
  kind text not null check (kind in ('quick', 'quiz', 'exit')),
  title text not null check (char_length(title) between 1 and 120),
  -- quick/exit: [{type: choice|true_false|short|scale|text, prompt, options: [text], correct: int|null}]
  -- quiz: [{question_id, type, prompt, options: [{id, label}]}]  (correct answers stay in question_answer_keys)
  items jsonb not null check (jsonb_typeof(items) = 'array' and jsonb_array_length(items) between 1 and 30 and pg_column_size(items) < 60000),
  current_index smallint not null default 0,
  revealed boolean not null default false,
  shown text check (char_length(shown) <= 500), -- one anonymous text answer on the projector
  keep_results boolean not null default false,
  started_at timestamptz not null default now(),
  ends_at timestamptz not null,
  ended_at timestamptz,
  created_by uuid references auth.users (id) on delete set null
);
create index live_activities_class_idx on public.live_activities (class_id, started_at desc);

create table public.live_responses (
  activity_id uuid not null references public.live_activities (id) on delete cascade,
  item_index smallint not null check (item_index between 0 and 29),
  user_id uuid not null references auth.users (id) on delete cascade,
  answer jsonb not null check (pg_column_size(answer) < 1200),
  correct boolean,
  created_at timestamptz not null default now(),
  primary key (activity_id, item_index, user_id)
);

alter table public.live_activities enable row level security;
alter table public.live_responses enable row level security;
-- Teachers read their class's activities directly (items hold quick-question answers); students only through RPCs.
create policy live_activities_manage on public.live_activities for select to authenticated using (private.can_manage_class(class_id));
create policy live_responses_read on public.live_responses for select to authenticated
  using (user_id = (select auth.uid())
      or private.can_manage_class((select a.class_id from public.live_activities a where a.id = activity_id)));
grant select on public.live_activities, public.live_responses to authenticated;
revoke insert, update, delete on public.live_activities, public.live_responses from anon, authenticated;

-- ---------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------
create or replace function private.require_live()
returns void language plpgsql stable security definer set search_path = '' as $$
begin
  if not private.feature_enabled('live_activities') then raise exception 'Live activities are switched off' using errcode = '42501'; end if;
end $$;

create or replace function private.live_running(a public.live_activities)
returns boolean language sql stable set search_path = '' as $$ select a.ended_at is null and a.ends_at > now() $$;

-- Realtime topics: live:<id> (class members) and live:<id>:t (teacher only).
create or replace function private.live_topic_allowed(p_topic text)
returns boolean language plpgsql stable security definer set search_path = '' as $$
declare v_id text := split_part(p_topic, ':', 2); v_t text := split_part(p_topic, ':', 3); v_class uuid;
begin
  if split_part(p_topic, ':', 1) <> 'live' or v_t not in ('', 't') or split_part(p_topic, ':', 4) <> ''
     or v_id !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    return false;
  end if;
  select class_id into v_class from public.live_activities where id = v_id::uuid;
  if v_class is null then return false; end if;
  return private.can_manage_class(v_class) or (v_t = '' and private.is_class_student(v_class));
end $$;
grant execute on function private.live_topic_allowed(text) to authenticated;

do $$
begin
  if to_regclass('realtime.messages') is not null then
    execute $p$create policy "live activity receive" on realtime.messages for select to authenticated
      using (realtime.messages.extension = 'broadcast' and private.live_topic_allowed((select realtime.topic())))$p$;
  end if;
end $$;

create or replace function private.live_send(p_topic text, p_event text, p_payload jsonb)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if to_regprocedure('realtime.send(jsonb,text,text,boolean)') is not null then
    execute 'select realtime.send($1, $2, $3, true)' using p_payload, p_event, p_topic;
  end if;
exception when others then null; -- a missed broadcast must never lose an answer; clients can reload the state
end $$;

-- What students may see of one item: never the correct answer.
create or replace function private.live_public_item(p jsonb)
returns jsonb language sql immutable set search_path = '' as $$ select p - 'correct' - 'question_id' $$;

-- Totals for one item: {"total": n, "counts": {"<choice>": n}} (text answers are counted, never listed).
create or replace function private.live_totals(p_activity uuid, p_index integer)
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('total', (select count(*) from public.live_responses where activity_id = p_activity and item_index = p_index),
    'correct', (select count(*) from public.live_responses where activity_id = p_activity and item_index = p_index and correct),
    'counts', coalesce((select jsonb_object_agg(k, n) from (
        select r.answer ->> 'choice' k, count(*) n from public.live_responses r
         where r.activity_id = p_activity and r.item_index = p_index and r.answer ? 'choice' group by 1) x), '{}'::jsonb));
$$;

-- The correct choice of an item (index for quick/exit, option id for quiz), or null.
create or replace function private.live_correct(a public.live_activities, p_index integer)
returns text language sql stable security definer set search_path = '' as $$
  select case when a.kind = 'quiz' then
      (select k.answer -> 'correct' ->> 0 from public.question_answer_keys k where k.question_id = (a.items -> p_index ->> 'question_id')::uuid)
    else a.items -> p_index ->> 'correct' end;
$$;

-- Clean one teacher-written item.
create or replace function private.live_clean_item(p jsonb, p_allowed text[])
returns jsonb language plpgsql immutable set search_path = '' as $$
declare v_type text := p ->> 'type'; v_prompt text := btrim(coalesce(p ->> 'prompt', '')); v_opts jsonb := '[]'; v_o jsonb; v_c int;
begin
  if v_type is null or not (v_type = any (p_allowed)) then raise exception 'Unknown question type' using errcode = '22023'; end if;
  if char_length(v_prompt) not between 1 and 500 then raise exception 'Write a question (up to 500 characters)' using errcode = '22023'; end if;
  if v_type = 'choice' then
    for v_o in select * from jsonb_array_elements(coalesce(p -> 'options', '[]')) loop
      if char_length(btrim(v_o #>> '{}')) between 1 and 200 then v_opts := v_opts || to_jsonb(btrim(v_o #>> '{}')); end if;
    end loop;
    if jsonb_array_length(v_opts) not between 2 and 6 then raise exception 'Give 2 to 6 choices' using errcode = '22023'; end if;
  elsif v_type = 'true_false' then v_opts := '["True", "False"]';
  elsif v_type = 'scale' then v_opts := '["1", "2", "3", "4"]';
  end if;
  v_c := case when v_type in ('choice', 'true_false') and jsonb_typeof(p -> 'correct') = 'number' then (p ->> 'correct')::int end;
  if v_c is not null and (v_c < 0 or v_c >= jsonb_array_length(v_opts)) then v_c := null; end if;
  return jsonb_strip_nulls(jsonb_build_object('type', v_type, 'prompt', v_prompt,
    'options', case when jsonb_array_length(v_opts) > 0 then v_opts end, 'correct', v_c));
end $$;

-- ---------------------------------------------------------------------------
-- Teacher RPCs
-- ---------------------------------------------------------------------------
-- Questions a teacher may play live: from their banks, or from their quizzes, and not in use (see the top).
create or replace function public.live_quiz_questions(p_class uuid, p_bank uuid default null, p_assessment uuid default null)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.require_live();
  if not private.can_manage_class(p_class) then raise exception 'Not allowed' using errcode = '42501'; end if;
  if p_assessment is not null and not private.can_manage_assessment(p_assessment) then raise exception 'Not allowed' using errcode = '42501'; end if;
  if p_bank is not null and not private.can_access_bank(p_bank) then raise exception 'Not allowed' using errcode = '42501'; end if;
  return coalesce((select jsonb_agg(jsonb_build_object('id', q.id, 'type', q.type, 'prompt', left(q.prompt, 300),
      'in_use', private.question_in_use(q.id)) order by q.created_at)
    from public.questions q
   where q.type in ('multiple_choice', 'true_false')
     and ((p_bank is not null and q.bank_id = p_bank)
       or (p_assessment is not null and exists (select 1 from public.assessment_questions aq where aq.assessment_id = p_assessment and aq.question_id = q.id)))
     and exists (select 1 from public.question_answer_keys k where k.question_id = q.id and jsonb_array_length(coalesce(k.answer -> 'correct', '[]')) > 0)), '[]'::jsonb);
end $$;

create or replace function public.live_start(p_class uuid, p_kind text, p_title text, p_items jsonb default '[]', p_question_ids uuid[] default null)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_items jsonb := '[]'; v_it jsonb; v_q uuid; q record; v_id uuid; v_title text := btrim(coalesce(p_title, '')); r record;
begin
  perform private.require_live();
  if not private.can_manage_class(p_class) then raise exception 'Only the class teacher can start a live activity' using errcode = '42501'; end if;
  if not private.feature_on('live_activities') then raise exception 'Starting live activities is paused for now' using errcode = '42501'; end if;
  if p_kind = 'quick' then
    if jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) <> 1 then raise exception 'A quick question has one question' using errcode = '22023'; end if;
    v_items := jsonb_build_array(private.live_clean_item(p_items -> 0, array['choice', 'true_false', 'short']));
    if v_title = '' then v_title := left(v_items -> 0 ->> 'prompt', 120); end if;
  elsif p_kind = 'exit' then
    v_items := jsonb_build_array(jsonb_build_object('type', 'scale', 'prompt', 'How well did you understand today’s lesson?', 'options', '["1", "2", "3", "4"]'::jsonb));
    if jsonb_typeof(p_items) = 'array' and jsonb_array_length(p_items) > 0 and coalesce(p_items -> 0 ->> 'prompt', '') <> '' then
      v_items := v_items || jsonb_build_array(private.live_clean_item(p_items -> 0, array['choice', 'true_false', 'short']));
    end if;
    v_items := v_items || jsonb_build_array(jsonb_build_object('type', 'text', 'prompt', 'What should we go over again?'));
    if v_title = '' then v_title := 'Exit ticket'; end if;
  elsif p_kind = 'quiz' then
    if p_question_ids is null or cardinality(p_question_ids) not between 1 and 30
       or (select count(distinct x) from unnest(p_question_ids) x) <> cardinality(p_question_ids) then
      raise exception 'Choose 1 to 30 different questions' using errcode = '22023';
    end if;
    foreach v_q in array p_question_ids loop
      select qq.id, qq.type, qq.prompt, qq.bank_id into q from public.questions qq where qq.id = v_q;
      if q.id is null or not (private.can_access_bank(q.bank_id) or exists (
            select 1 from public.assessment_questions aq where aq.question_id = q.id and private.can_manage_assessment(aq.assessment_id))) then
        raise exception 'You can only use questions from your own question banks or quizzes' using errcode = '42501';
      end if;
      if q.type not in ('multiple_choice', 'true_false') then raise exception 'Live quizzes use choice and true/false questions' using errcode = '22023'; end if;
      if private.question_in_use(q.id) then
        raise exception 'A question is in a quiz, test or exam that is still open (or not yet open), or in a daily challenge open now. Use it live once that has closed for everyone.' using errcode = '22023';
      end if;
      v_items := v_items || jsonb_build_array(jsonb_build_object('question_id', q.id, 'type', 'choice', 'prompt', left(q.prompt, 2000),
        'options', coalesce((select jsonb_agg(jsonb_build_object('id', o.id, 'label', left(o.label, 300)) order by o.position) from public.question_options o where o.question_id = q.id), '[]'::jsonb)));
    end loop;
    if v_title = '' then v_title := 'Live quiz'; end if;
  else
    raise exception 'Unknown activity' using errcode = '22023';
  end if;
  -- One running activity per class: end any other.
  update public.live_activities set ended_at = now() where class_id = p_class and ended_at is null;
  insert into public.live_activities (class_id, kind, title, items, ends_at, created_by)
  values (p_class, p_kind, left(v_title, 120), v_items, now() + make_interval(mins => coalesce(private.limit_value('live_activities', 'max_minutes'), 60)::int), auth.uid())
  returning id into v_id;
  for r in select e.user_id from public.class_enrolments e where e.class_id = p_class and e.status = 'active' and e.user_id <> auth.uid() loop
    perform private.notify(r.user_id, 'live_activity', case p_kind when 'quiz' then 'Live quiz starting' when 'exit' then 'Exit ticket' else 'Quick question' end,
      left(v_title, 120), '/learn/activity/' || v_id, jsonb_build_object('activity_id', v_id, 'class_id', p_class));
  end loop;
  return v_id;
end $$;

-- reveal | next | prev | end | keep | show (p_arg {user_id, item_index}) | hide
create or replace function public.live_control(p_id uuid, p_action text, p_arg jsonb default '{}')
returns jsonb language plpgsql security definer set search_path = '' as $$
declare a public.live_activities; v_text text;
begin
  perform private.require_live();
  select * into a from public.live_activities where id = p_id;
  if a.id is null or not private.can_manage_class(a.class_id) then raise exception 'Not allowed' using errcode = '42501'; end if;
  if p_action = 'keep' then
    update public.live_activities set keep_results = coalesce((p_arg ->> 'keep')::boolean, true) where id = p_id;
    return public.live_state(p_id);
  end if;
  if not private.live_running(a) then raise exception 'This activity has ended' using errcode = '22023'; end if;
  case p_action
    when 'reveal' then update public.live_activities set revealed = true where id = p_id;
    when 'next' then
      if a.current_index + 1 >= jsonb_array_length(a.items) then raise exception 'That was the last question' using errcode = '22023'; end if;
      update public.live_activities set current_index = current_index + 1, revealed = false, shown = null where id = p_id;
    when 'prev' then
      if a.current_index = 0 then raise exception 'This is the first question' using errcode = '22023'; end if;
      update public.live_activities set current_index = current_index - 1, revealed = false, shown = null where id = p_id;
    when 'end' then update public.live_activities set ended_at = now(), shown = null where id = p_id;
    when 'show' then
      select coalesce(r.answer ->> 'text', '') into v_text from public.live_responses r
       where r.activity_id = p_id and r.user_id = (p_arg ->> 'user_id')::uuid and r.item_index = (p_arg ->> 'item_index')::int;
      if coalesce(v_text, '') = '' then raise exception 'No written answer to show' using errcode = '22023'; end if;
      update public.live_activities set shown = left(v_text, 500) where id = p_id;
    when 'hide' then update public.live_activities set shown = null where id = p_id;
    else raise exception 'Unknown action' using errcode = '22023';
  end case;
  select * into a from public.live_activities where id = p_id;
  -- Class channel: only what every student may see.
  if p_action <> 'show' and p_action <> 'hide' then
    perform private.live_send('live:' || p_id, 'state', jsonb_build_object('index', a.current_index, 'revealed', a.revealed, 'ended', a.ended_at is not null));
  end if;
  -- Teacher channel (teacher's device and projector): totals and the anonymous shown answer.
  perform private.live_send('live:' || p_id || ':t', 'state', jsonb_build_object('index', a.current_index, 'revealed', a.revealed,
    'ended', a.ended_at is not null, 'shown', a.shown));
  return public.live_state(p_id);
end $$;

-- Names and answers for one item: the teacher's own device only (never the projector, which shows totals).
create or replace function public.live_answers(p_id uuid, p_index integer)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare a public.live_activities;
begin
  select * into a from public.live_activities where id = p_id;
  if a.id is null or not private.can_manage_class(a.class_id) then raise exception 'Not allowed' using errcode = '42501'; end if;
  return coalesce((select jsonb_agg(jsonb_build_object('user_id', r.user_id, 'name', coalesce(p.full_name, 'Student'),
      'choice', r.answer ->> 'choice', 'text', r.answer ->> 'text', 'correct', r.correct) order by p.full_name)
    from public.live_responses r left join public.profiles p on p.id = r.user_id
   where r.activity_id = p_id and r.item_index = p_index), '[]'::jsonb);
end $$;

-- Recent activities of a class with a short summary (teacher).
create or replace function public.live_recent(p_class uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if not private.can_manage_class(p_class) then raise exception 'Not allowed' using errcode = '42501'; end if;
  return coalesce((select jsonb_agg(jsonb_build_object('id', a.id, 'kind', a.kind, 'title', a.title, 'started_at', a.started_at,
      'running', private.live_running(a), 'keep_results', a.keep_results,
      'students', (select count(distinct r.user_id) from public.live_responses r where r.activity_id = a.id)) order by a.started_at desc)
    from (select * from public.live_activities where class_id = p_class order by started_at desc limit 20) a), '[]'::jsonb);
end $$;

-- ---------------------------------------------------------------------------
-- Shared state (teacher and students) and answering
-- ---------------------------------------------------------------------------
create or replace function public.live_running_in_class(p_class uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if not private.feature_enabled('live_activities') then return null; end if;
  if not (private.can_manage_class(p_class) or private.is_class_student(p_class)) then return null; end if;
  return (select jsonb_build_object('id', a.id, 'kind', a.kind, 'title', a.title)
            from public.live_activities a where a.class_id = p_class and private.live_running(a) order by a.started_at desc limit 1);
end $$;

create or replace function public.live_state(p_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare a public.live_activities; v_teacher boolean; v_running boolean; v_items jsonb; v_mine jsonb; v_n int; i int;
begin
  select * into a from public.live_activities where id = p_id;
  if a.id is null then raise exception 'Activity not found' using errcode = '42501'; end if;
  v_teacher := private.can_manage_class(a.class_id);
  if not v_teacher then
    perform private.require_live();
    if not private.is_class_student(a.class_id) then raise exception 'This activity is not for your class' using errcode = '42501'; end if;
  end if;
  v_running := private.live_running(a);
  v_n := jsonb_array_length(a.items);
  if v_teacher then
    select jsonb_agg(it.value || jsonb_build_object('index', it.ord - 1, 'correct_choice', private.live_correct(a, (it.ord - 1)::int),
        'totals', private.live_totals(a.id, (it.ord - 1)::int)) order by it.ord) into v_items
      from jsonb_array_elements(a.items) with ordinality it(value, ord);
    return jsonb_build_object('id', a.id, 'class_id', a.class_id, 'kind', a.kind, 'title', a.title, 'teacher', true, 'running', v_running,
      'index', a.current_index, 'count', v_n, 'revealed', a.revealed, 'shown', a.shown, 'keep_results', a.keep_results,
      'ends_at', a.ends_at, 'started_at', a.started_at, 'items', v_items,
      'students', (select count(*) from public.class_enrolments e where e.class_id = a.class_id and e.status = 'active'));
  end if;
  select coalesce(jsonb_object_agg(r.item_index::text, r.answer || jsonb_build_object('correct', case when a.kind = 'exit' or a.revealed or not v_running then r.correct end)), '{}'::jsonb)
    into v_mine from public.live_responses r where r.activity_id = a.id and r.user_id = auth.uid();
  if a.kind = 'exit' then
    select jsonb_agg(private.live_public_item(it.value) || jsonb_build_object('index', it.ord - 1) order by it.ord) into v_items
      from jsonb_array_elements(a.items) with ordinality it(value, ord);
  else
    i := a.current_index;
    v_items := jsonb_build_array(private.live_public_item(a.items -> i) || jsonb_build_object('index', i)
      || case when a.revealed then jsonb_build_object('correct_choice', private.live_correct(a, i), 'totals', private.live_totals(a.id, i) - 'correct') else '{}'::jsonb end);
  end if;
  return jsonb_build_object('id', a.id, 'class_id', a.class_id, 'kind', a.kind, 'title', a.title, 'teacher', false, 'running', v_running,
    'index', a.current_index, 'count', v_n, 'revealed', a.revealed, 'items', case when v_running then v_items else '[]'::jsonb end, 'mine', v_mine);
end $$;

create or replace function public.live_answer(p_id uuid, p_index integer, p_answer jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare a public.live_activities; v_item jsonb; v_choice text; v_text text; v_ans jsonb; v_correct boolean; v_right text;
begin
  perform private.require_live();
  select * into a from public.live_activities where id = p_id;
  if a.id is null or not private.is_class_student(a.class_id) then raise exception 'This activity is not for your class' using errcode = '42501'; end if;
  if not private.live_running(a) then raise exception 'This activity has ended' using errcode = '22023'; end if;
  if a.kind <> 'exit' and (p_index <> a.current_index or a.revealed) then
    raise exception 'This question has closed' using errcode = '22023';
  end if;
  v_item := a.items -> p_index;
  if v_item is null then raise exception 'Unknown question' using errcode = '22023'; end if;
  if v_item ->> 'type' in ('short', 'text') then
    v_text := btrim(coalesce(p_answer ->> 'text', ''));
    if char_length(v_text) not between 1 and 300 then raise exception 'Write up to 300 characters' using errcode = '22023'; end if;
    v_ans := jsonb_build_object('text', v_text);
  else
    v_choice := p_answer ->> 'choice';
    if a.kind = 'quiz' then
      if not exists (select 1 from jsonb_array_elements(v_item -> 'options') o where o ->> 'id' = v_choice) then raise exception 'Pick one of the choices' using errcode = '22023'; end if;
    elsif v_choice is null or v_choice !~ '^[0-9]$' or v_choice::int >= jsonb_array_length(coalesce(v_item -> 'options', '[]')) then
      raise exception 'Pick one of the choices' using errcode = '22023';
    end if;
    v_ans := jsonb_build_object('choice', v_choice);
    v_right := private.live_correct(a, p_index);
    v_correct := case when v_right is not null then v_choice = v_right end;
  end if;
  insert into public.live_responses (activity_id, item_index, user_id, answer, correct)
  values (p_id, p_index, auth.uid(), v_ans, v_correct)
  on conflict (activity_id, item_index, user_id) do update set answer = excluded.answer, correct = excluded.correct, created_at = now();
  -- Only the teacher channel hears about answers, as totals.
  perform private.live_send('live:' || p_id || ':t', 'answer', jsonb_build_object('index', p_index, 'totals', private.live_totals(p_id, p_index)));
  return jsonb_build_object('ok', true, 'index', p_index);
end $$;

-- ---------------------------------------------------------------------------
-- Nightly cleanup: end overdue activities; drop quick-question answers the day after unless kept.
-- ---------------------------------------------------------------------------
create or replace function private.cleanup_live()
returns void language plpgsql security definer set search_path = '' as $$
begin
  update public.live_activities set ended_at = ends_at where ended_at is null and ends_at <= now();
  delete from public.live_responses r using public.live_activities a
   where a.id = r.activity_id and a.kind = 'quick' and not a.keep_results and coalesce(a.ended_at, a.ends_at) < now() - interval '1 day';
end $$;

do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('pje-usage-cleanup', '17 2 * * *', 'select private.cleanup_usage_counters(); select private.purge_course_bin(); select private.cleanup_email(); delete from private.push_held where created_at < now() - interval ''2 days''; delete from public.xp_events where created_at < now() - interval ''35 days''; select private.cleanup_live()');
  end if;
exception when others then raise notice 'live cleanup not scheduled: %', sqlerrm;
end $$;

revoke execute on function private.require_live(), private.live_running(public.live_activities), private.live_send(text, text, jsonb),
  private.live_public_item(jsonb), private.live_totals(uuid, integer), private.live_correct(public.live_activities, integer),
  private.live_clean_item(jsonb, text[]), private.cleanup_live() from public, anon, authenticated;
revoke execute on function public.live_quiz_questions(uuid, uuid, uuid), public.live_start(uuid, text, text, jsonb, uuid[]),
  public.live_control(uuid, text, jsonb), public.live_answers(uuid, integer), public.live_recent(uuid),
  public.live_running_in_class(uuid), public.live_state(uuid), public.live_answer(uuid, integer, jsonb) from public, anon;
grant execute on function public.live_quiz_questions(uuid, uuid, uuid), public.live_start(uuid, text, text, jsonb, uuid[]),
  public.live_control(uuid, text, jsonb), public.live_answers(uuid, integer), public.live_recent(uuid),
  public.live_running_in_class(uuid), public.live_state(uuid), public.live_answer(uuid, integer, jsonb) to authenticated;
