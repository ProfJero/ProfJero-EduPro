-- Phase 2.1 · Daily quiz challenges, behind features.daily_challenges (off by default),
-- with opt-in challenge emails behind features.challenge_email (off by default).
-- * A teacher schedules one short challenge (5–10 auto-marked questions from a question bank) per class per day.
-- * Practice only: attempts live in their own table and never reach assessments, grades or the gradebook.
-- * Weekly class leaderboard: top 10 plus the student's own position, names as "First I." or hidden.
-- * Emails: opt-in by the learner, confirmed by a link in a confirmation email, one-click unsubscribe in
--   every email, a teacher can switch them off for a whole class, and the platform sends at most
--   limits.email.platform_day (400) a day. If more people opt in than the cap allows, those emailed least
--   recently go first (fair rotation). In-app and push notifications go to everyone either way.
-- * Sending: the database queues messages and hands them in batches of 25 to the worker
--   (/api/email/send, Gmail SMTP). It runs inside the existing 5-minute scheduled-posts job: no new job,
--   no client polling. Queue rows keep no copy of the address or text and are deleted after 30 days.

insert into public.platform_settings (key, value, is_public, description) values
  ('features.daily_challenges', 'false'::jsonb, true, 'Phase 2.1 · Daily quiz challenges: teachers schedule a short practice quiz per class per day, with a weekly class leaderboard (not in the gradebook)'),
  ('features.challenge_email', 'false'::jsonb, true, 'Phase 2.1 · Challenge emails through Gmail: learners opt in and confirm, one-click unsubscribe, at most limits.email platform_day a day')
on conflict (key) do nothing;

-- The default email cap becomes 400 a day (Gmail allows about 500 for a personal account).
create or replace function private.limit_defaults()
returns jsonb language sql immutable set search_path = '' as $$
  select '{
    "ai":           {"enabled": true,  "per_user_day": 20, "teacher_per_day": 40, "platform_day": 1500, "max_message_chars": 4000, "max_output_tokens": 8000},
    "uploads":      {"enabled": true,  "per_user_day": 20, "avatar_mb": 2, "course_media_mb": 50, "submission_mb": 10},
    "code_runner":  {"enabled": true,  "per_user_day": 60},
    "push":         {"enabled": true,  "per_user_day": 40},
    "email":        {"enabled": false, "platform_day": 400},
    "messages":     {"enabled": true,  "per_user_day": 300, "max_chars": 4000},
    "discussions":  {"enabled": true,  "per_user_day": 5},
    "presence":     {"enabled": true},
    "error_reports":{"enabled": true,  "per_device_hour": 5, "keep_days": 14}
  }'::jsonb;
$$;
-- Stored settings are never changed by a migration: email stays paused (limits.email enabled = false)
-- until the admin switches it on in Usage limits & switches, and a cap the admin saved keeps winning.

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------
create table public.daily_challenges (
  id uuid primary key default gen_random_uuid(),
  class_id uuid not null references public.school_classes (id) on delete cascade,
  bank_id uuid references public.question_banks (id) on delete set null,
  title text not null check (char_length(title) between 2 and 120),
  day date not null,
  opens_at timestamptz not null,
  closes_at timestamptz not null,
  question_ids uuid[] not null check (cardinality(question_ids) between 5 and 10),
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  notified_at timestamptz,
  unique (class_id, day),
  check (closes_at > opens_at and closes_at - opens_at <= interval '24 hours')
);
create index daily_challenges_day_idx on public.daily_challenges (day, opens_at);
alter table public.daily_challenges enable row level security;

create table public.daily_challenge_attempts (
  challenge_id uuid not null references public.daily_challenges (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  started_at timestamptz not null default now(),
  submitted_at timestamptz,
  correct integer not null default 0,
  total integer not null default 0,
  points integer not null default 0,
  answers jsonb not null default '{}'::jsonb check (pg_column_size(answers) <= 20000),
  primary key (challenge_id, user_id)
);
create index daily_challenge_attempts_user_idx on public.daily_challenge_attempts (user_id, submitted_at desc);
alter table public.daily_challenge_attempts enable row level security;

-- Per-learner choices. Only readable by the learner; changed through the RPCs below.
create table public.learner_prefs (
  user_id uuid primary key references auth.users (id) on delete cascade,
  hide_name boolean not null default false,
  challenge_email text not null default 'off' check (challenge_email in ('off', 'pending', 'on')),
  email_requested_at timestamptz,
  email_confirmed_at timestamptz,
  last_emailed_at timestamptz,
  updated_at timestamptz not null default now()
);
alter table public.learner_prefs enable row level security;

create table public.class_challenge_settings (
  class_id uuid primary key references public.school_classes (id) on delete cascade,
  emails_off boolean not null default false,
  updated_by uuid references auth.users (id) on delete set null,
  updated_at timestamptz not null default now()
);
alter table public.class_challenge_settings enable row level security;

-- Private: confirmation tokens (hashed) and the send queue.
create table private.email_tokens (
  token_hash text primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  expires_at timestamptz not null
);
create index email_tokens_user_idx on private.email_tokens (user_id);

create table private.email_outbox (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  kind text not null check (kind in ('confirm', 'challenge')),
  day date not null default (now() at time zone 'Africa/Accra')::date,
  token text, -- raw confirmation token, cleared once sent (confirm emails only)
  status text not null default 'queued' check (status in ('queued', 'sending', 'sent', 'failed')),
  attempts integer not null default 0,
  error text,
  created_at timestamptz not null default now(),
  claimed_at timestamptz,
  sent_at timestamptz
);
create unique index email_outbox_challenge_once on private.email_outbox (user_id, day) where kind = 'challenge';
create index email_outbox_status_idx on private.email_outbox (status, created_at);
create index email_outbox_day_idx on private.email_outbox (day);
revoke all on private.email_tokens, private.email_outbox from public, anon, authenticated;

-- Signing key for unsubscribe links (made once, kept in the private config table).
insert into private.app_config (key, value)
select 'email_key', encode(extensions.gen_random_bytes(32), 'hex')
where not exists (select 1 from private.app_config where key = 'email_key');

-- ---------------------------------------------------------------------------
-- RLS
-- ---------------------------------------------------------------------------
create policy daily_challenges_select on public.daily_challenges for select to authenticated
  using (private.feature_enabled('daily_challenges') and (
    private.can_manage_class(class_id) or (private.is_class_student(class_id) and opens_at <= now())));
-- No insert/update/delete policies: teachers use the RPCs below, which check the bank and questions.

create policy daily_challenge_attempts_select on public.daily_challenge_attempts for select to authenticated
  using (user_id = (select auth.uid())
    or private.can_manage_class((select c.class_id from public.daily_challenges c where c.id = challenge_id)));

create policy learner_prefs_select on public.learner_prefs for select to authenticated
  using (user_id = (select auth.uid()));

create policy class_challenge_settings_select on public.class_challenge_settings for select to authenticated
  using (private.can_manage_class(class_id) or private.is_class_student(class_id));

grant select on public.daily_challenges, public.daily_challenge_attempts, public.learner_prefs, public.class_challenge_settings to authenticated;
revoke insert, update, delete on public.daily_challenges, public.daily_challenge_attempts, public.learner_prefs, public.class_challenge_settings from anon, authenticated;

-- ---------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------
create or replace function private.require_challenges()
returns void language plpgsql stable security definer set search_path = '' as $$
begin
  if not private.feature_enabled('daily_challenges') then
    raise exception 'Daily challenges are switched off' using errcode = '42501';
  end if;
end $$;

create or replace function private.accra_today()
returns date language sql stable set search_path = '' as $$ select (now() at time zone 'Africa/Accra')::date $$;

-- "Ama K." from "Ama Kwarteng Mensah"; never the full surname.
create or replace function private.short_name(p_full text)
returns text language sql immutable set search_path = '' as $$
  select case
    when coalesce(btrim(p_full), '') = '' then 'Student'
    when position(' ' in btrim(p_full)) = 0 then btrim(p_full)
    else split_part(btrim(p_full), ' ', 1) || ' ' || upper(left(regexp_replace(btrim(p_full), '^.*\s', ''), 1)) || '.'
  end;
$$;

create or replace function private.html_escape(p text)
returns text language sql immutable set search_path = '' as $$
  select replace(replace(replace(replace(coalesce(p, ''), '&', '&amp;'), '<', '&lt;'), '>', '&gt;'), '"', '&quot;');
$$;

-- Question types the server can mark on its own.
create or replace function private.challenge_question_ok(p_question uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.questions q
    where q.id = p_question
      and (q.type in ('multiple_choice', 'multiple_select', 'true_false', 'matching', 'ordering')
        or (q.type = 'fill_blank' and exists (select 1 from public.question_answer_keys k
              where k.question_id = q.id and jsonb_array_length(coalesce(k.answer -> 'accepted', '[]')) > 0))));
$$;

create or replace function private.challenge_streak(p_user uuid)
returns integer language plpgsql stable security definer set search_path = '' as $$
declare v_days date[]; v_n integer := 0; v_d date := private.accra_today();
begin
  select array_agg(distinct c.day order by c.day desc) into v_days
    from public.daily_challenge_attempts a join public.daily_challenges c on c.id = a.challenge_id
   where a.user_id = p_user and a.submitted_at is not null and c.day > v_d - 60;
  if v_days is null then return 0; end if;
  if not (v_d = any (v_days)) then v_d := v_d - 1; end if; -- today not done yet: the streak is still alive
  while v_d = any (v_days) loop v_n := v_n + 1; v_d := v_d - 1; end loop;
  return v_n;
end $$;

-- ---------------------------------------------------------------------------
-- Teacher RPCs
-- ---------------------------------------------------------------------------
create or replace function public.schedule_daily_challenge(
  p_class uuid, p_day date, p_title text, p_question_ids uuid[], p_bank uuid default null,
  p_opens time default '06:00', p_closes time default '21:00')
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_id uuid; v_q uuid; v_opens timestamptz; v_closes timestamptz;
begin
  perform private.require_challenges();
  if not private.can_manage_class(p_class) then raise exception 'Only the class teacher can schedule challenges' using errcode = '42501'; end if;
  if p_day < private.accra_today() then raise exception 'Pick today or a later day' using errcode = '22023'; end if;
  if p_question_ids is null or cardinality(p_question_ids) not between 5 and 10
     or (select count(distinct x) from unnest(p_question_ids) x) <> cardinality(p_question_ids) then
    raise exception 'Choose 5 to 10 different questions' using errcode = '22023';
  end if;
  foreach v_q in array p_question_ids loop
    if not exists (select 1 from public.questions q where q.id = v_q and private.can_access_bank(q.bank_id)) then
      raise exception 'You can only use questions from your own question banks' using errcode = '42501';
    end if;
    if not private.challenge_question_ok(v_q) then
      raise exception 'Daily challenges use questions the computer can mark (choice, true/false, fill in the blank with answers, matching, ordering)' using errcode = '22023';
    end if;
  end loop;
  v_opens := (p_day + coalesce(p_opens, '06:00')) at time zone 'Africa/Accra';
  v_closes := (p_day + coalesce(p_closes, '21:00')) at time zone 'Africa/Accra';
  if v_closes <= v_opens then raise exception 'The closing time must be after the opening time' using errcode = '22023'; end if;
  insert into public.daily_challenges (class_id, bank_id, title, day, opens_at, closes_at, question_ids, created_by)
  values (p_class, p_bank, btrim(p_title), p_day, v_opens, v_closes, p_question_ids, auth.uid())
  on conflict (class_id, day) do update set bank_id = excluded.bank_id, title = excluded.title, opens_at = excluded.opens_at,
    closes_at = excluded.closes_at, question_ids = excluded.question_ids,
    notified_at = case when excluded.opens_at > now() then null else public.daily_challenges.notified_at end
  where not exists (select 1 from public.daily_challenge_attempts a where a.challenge_id = public.daily_challenges.id)
  returning id into v_id;
  if v_id is null then raise exception 'Students have already taken this challenge, so it can no longer be changed' using errcode = '22023'; end if;
  return v_id;
end $$;

-- Fill the next days (that have no challenge yet) with random questions from one bank.
create or replace function public.fill_daily_challenges(
  p_class uuid, p_bank uuid, p_start date, p_days integer default 10, p_count integer default 5,
  p_skip_weekends boolean default true, p_title text default null)
returns integer language plpgsql security definer set search_path = '' as $$
declare v_d date := p_start; v_end date; v_pool uuid[]; v_pick uuid[]; v_n integer := 0; v_used uuid[] := '{}'; v_title text;
begin
  perform private.require_challenges();
  if not private.can_manage_class(p_class) then raise exception 'Only the class teacher can schedule challenges' using errcode = '42501'; end if;
  if not private.can_access_bank(p_bank) then raise exception 'You can only use your own question banks' using errcode = '42501'; end if;
  if p_days not between 1 and 14 or p_count not between 5 and 10 then raise exception 'Up to 14 days, 5 to 10 questions each' using errcode = '22023'; end if;
  if p_start < private.accra_today() then v_d := private.accra_today(); end if;
  v_end := v_d + 30;
  select array_agg(q.id) into v_pool from public.questions q where q.bank_id = p_bank and private.challenge_question_ok(q.id);
  if coalesce(cardinality(v_pool), 0) < p_count then
    raise exception 'This bank has % questions the computer can mark; a challenge needs %', coalesce(cardinality(v_pool), 0), p_count using errcode = '22023';
  end if;
  select coalesce(nullif(btrim(p_title), ''), 'Daily challenge: ' || b.title) into v_title from public.question_banks b where b.id = p_bank;
  v_title := left(v_title, 120);
  while v_n < p_days and v_d <= v_end loop
    if not (p_skip_weekends and extract(isodow from v_d) in (6, 7))
       and not exists (select 1 from public.daily_challenges c where c.class_id = p_class and c.day = v_d) then
      -- prefer questions not used yet in this run, so days repeat as little as possible
      select array_agg(id) into v_pick from (
        select x as id from unnest(v_pool) x order by (x = any (v_used)), random() limit p_count) s;
      v_used := v_used || v_pick;
      insert into public.daily_challenges (class_id, bank_id, title, day, opens_at, closes_at, question_ids, created_by)
      values (p_class, p_bank, v_title, v_d, (v_d + time '06:00') at time zone 'Africa/Accra', (v_d + time '21:00') at time zone 'Africa/Accra', v_pick, auth.uid());
      v_n := v_n + 1;
    end if;
    v_d := v_d + 1;
  end loop;
  return v_n;
end $$;

create or replace function public.delete_daily_challenge(p_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare v_class uuid;
begin
  perform private.require_challenges();
  select class_id into v_class from public.daily_challenges where id = p_id;
  if v_class is null or not private.can_manage_class(v_class) then raise exception 'Not allowed' using errcode = '42501'; end if;
  delete from public.daily_challenges where id = p_id;
end $$;

-- Teacher view: the class's challenges between two days, with how many took part.
create or replace function public.class_daily_challenges(p_class uuid, p_from date default null, p_to date default null)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_from date := coalesce(p_from, private.accra_today() - 7); v_to date := coalesce(p_to, private.accra_today() + 21);
begin
  perform private.require_challenges();
  if not private.can_manage_class(p_class) then raise exception 'Not allowed' using errcode = '42501'; end if;
  return jsonb_build_object(
    'emails_off', coalesce((select s.emails_off from public.class_challenge_settings s where s.class_id = p_class), false),
    'students', (select count(*) from public.class_enrolments e where e.class_id = p_class and e.status = 'active'),
    'challenges', coalesce((select jsonb_agg(jsonb_build_object(
        'id', c.id, 'title', c.title, 'day', c.day, 'opens_at', c.opens_at, 'closes_at', c.closes_at,
        'questions', cardinality(c.question_ids), 'bank_id', c.bank_id,
        'taken', (select count(*) from public.daily_challenge_attempts a where a.challenge_id = c.id and a.submitted_at is not null),
        'average', (select round(avg(a.correct::numeric * 100 / nullif(a.total, 0))) from public.daily_challenge_attempts a where a.challenge_id = c.id and a.submitted_at is not null)
      ) order by c.day) from public.daily_challenges c where c.class_id = p_class and c.day between v_from and v_to), '[]'::jsonb));
end $$;

create or replace function public.set_class_challenge_emails(p_class uuid, p_on boolean)
returns void language plpgsql security definer set search_path = '' as $$
begin
  perform private.require_challenges();
  if not private.can_manage_class(p_class) then raise exception 'Only the class teacher can change this' using errcode = '42501'; end if;
  insert into public.class_challenge_settings (class_id, emails_off, updated_by, updated_at)
  values (p_class, not p_on, auth.uid(), now())
  on conflict (class_id) do update set emails_off = excluded.emails_off, updated_by = excluded.updated_by, updated_at = now();
end $$;

-- ---------------------------------------------------------------------------
-- Learner RPCs
-- ---------------------------------------------------------------------------
-- Today's challenges in my classes (open now or opening later today), with my result.
create or replace function public.my_daily_challenges()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_uid uuid := auth.uid();
begin
  if v_uid is null or not private.feature_enabled('daily_challenges') then return jsonb_build_object('enabled', false); end if;
  return jsonb_build_object('enabled', true, 'streak', private.challenge_streak(v_uid),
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
end $$;

-- The questions, without answers. Starting records the start time; it can be opened again until handed in.
create or replace function public.start_daily_challenge(p_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := auth.uid(); c public.daily_challenges; a public.daily_challenge_attempts;
begin
  perform private.require_challenges();
  select * into c from public.daily_challenges where id = p_id;
  if c.id is null or not private.is_class_student(c.class_id) then raise exception 'This challenge is not for your class' using errcode = '42501'; end if;
  select * into a from public.daily_challenge_attempts where challenge_id = p_id and user_id = v_uid;
  if a.submitted_at is not null then return public.daily_challenge_result(p_id); end if;
  if now() < c.opens_at then raise exception 'This challenge opens at %', to_char(c.opens_at at time zone 'Africa/Accra', 'HH24:MI') using errcode = '22023'; end if;
  if now() > c.closes_at then raise exception 'This challenge has closed' using errcode = '22023'; end if;
  insert into public.daily_challenge_attempts (challenge_id, user_id, total) values (p_id, v_uid, cardinality(c.question_ids))
  on conflict do nothing;
  return jsonb_build_object('id', c.id, 'title', c.title, 'closes_at', c.closes_at, 'submitted', false,
    'questions', (select jsonb_agg(jsonb_build_object('id', q.id, 'type', q.type, 'prompt', q.prompt, 'data', q.data,
        'options', coalesce((select jsonb_agg(jsonb_build_object('id', o.id, 'label', o.label) order by o.position) from public.question_options o where o.question_id = q.id), '[]'::jsonb))
      order by x.ord)
      from unnest(c.question_ids) with ordinality x(qid, ord) join public.questions q on q.id = x.qid));
end $$;

create or replace function public.submit_daily_challenge(p_id uuid, p_answers jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := auth.uid(); c public.daily_challenges; v_correct integer := 0; v_total integer := 0; v_q uuid; g record; v_key jsonb; v_type public.question_type; v_marks numeric;
begin
  perform private.require_challenges();
  if p_answers is null or jsonb_typeof(p_answers) <> 'object' or pg_column_size(p_answers) > 20000 then raise exception 'Answers are too long' using errcode = '22023'; end if;
  select * into c from public.daily_challenges where id = p_id;
  if c.id is null or not private.is_class_student(c.class_id) then raise exception 'This challenge is not for your class' using errcode = '42501'; end if;
  if not exists (select 1 from public.daily_challenge_attempts where challenge_id = p_id and user_id = v_uid and submitted_at is null) then
    if exists (select 1 from public.daily_challenge_attempts where challenge_id = p_id and user_id = v_uid) then return public.daily_challenge_result(p_id); end if;
    raise exception 'Start the challenge first' using errcode = '22023';
  end if;
  if now() > c.closes_at + interval '2 minutes' then raise exception 'This challenge has closed' using errcode = '22023'; end if;
  foreach v_q in array c.question_ids loop
    v_total := v_total + 1;
    select q.type, q.marks, k.answer into v_type, v_marks, v_key from public.questions q left join public.question_answer_keys k on k.question_id = q.id where q.id = v_q;
    if v_type is null then continue; end if;
    select * into g from private.grade_response(v_type, p_answers -> v_q::text, coalesce(v_key, '{}'::jsonb), coalesce(v_marks, 1));
    if coalesce(g.correct, false) then v_correct := v_correct + 1; end if;
  end loop;
  update public.daily_challenge_attempts
     set submitted_at = now(), correct = v_correct, total = v_total,
         points = v_correct * 10 + case when v_correct = v_total then 5 else 0 end,
         answers = p_answers
   where challenge_id = p_id and user_id = v_uid;
  return public.daily_challenge_result(p_id);
end $$;

-- After handing in: what was right, the correct answers and explanations (practice only).
create or replace function public.daily_challenge_result(p_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_uid uuid := auth.uid(); c public.daily_challenges; a public.daily_challenge_attempts;
begin
  select * into c from public.daily_challenges where id = p_id;
  select * into a from public.daily_challenge_attempts where challenge_id = p_id and user_id = v_uid;
  if c.id is null or a.submitted_at is null then raise exception 'Not handed in yet' using errcode = '42501'; end if;
  return jsonb_build_object('id', c.id, 'title', c.title, 'class_id', c.class_id, 'submitted', true,
    'correct', a.correct, 'total', a.total, 'points', a.points, 'streak', private.challenge_streak(v_uid),
    'questions', (select jsonb_agg(jsonb_build_object('id', q.id, 'type', q.type, 'prompt', q.prompt, 'data', q.data,
        'explanation', q.explanation, 'answer', k.answer, 'response', a.answers -> q.id::text,
        'correct', coalesce((select g.correct from private.grade_response(q.type, a.answers -> q.id::text, coalesce(k.answer, '{}'::jsonb), q.marks) g), false),
        'options', coalesce((select jsonb_agg(jsonb_build_object('id', o.id, 'label', o.label) order by o.position) from public.question_options o where o.question_id = q.id), '[]'::jsonb))
      order by x.ord)
      from unnest(c.question_ids) with ordinality x(qid, ord) join public.questions q on q.id = x.qid
      left join public.question_answer_keys k on k.question_id = q.id));
end $$;

-- Weekly board (Monday to Sunday, Ghana time): top 10 and my own position.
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
       where c.class_id = p_class and c.day between v_start and v_start + 6 and a.submitted_at is not null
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

create or replace function public.set_hide_name(p_hide boolean)
returns void language sql security definer set search_path = '' as $$
  insert into public.learner_prefs (user_id, hide_name) values (auth.uid(), coalesce(p_hide, false))
  on conflict (user_id) do update set hide_name = excluded.hide_name, updated_at = now();
$$;

-- ---------------------------------------------------------------------------
-- Email: opt in (with confirmation), confirm, unsubscribe
-- ---------------------------------------------------------------------------
create or replace function private.email_ready()
returns boolean language sql stable security definer set search_path = '' as $$
  select private.feature_enabled('daily_challenges') and private.feature_enabled('challenge_email') and private.feature_on('email');
$$;

create or replace function private.unsubscribe_token(p_user uuid)
returns text language sql stable security definer set search_path = '' as $$
  select replace(p_user::text, '-', '') || left(encode(extensions.hmac(p_user::text, private.config('email_key'), 'sha256'), 'hex'), 32);
$$;

create or replace function private.app_url()
returns text language sql stable security definer set search_path = '' as $$
  select rtrim(coalesce(private.config('app_url'), private.config('api_url'), 'https://profjero-edupro.pages.dev'), '/');
$$;

create or replace function public.my_challenge_email()
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('available', private.email_ready(),
    'status', coalesce((select p.challenge_email from public.learner_prefs p where p.user_id = auth.uid()), 'off'),
    'email', (select u.email from auth.users u where u.id = auth.uid()),
    'hide_name', coalesce((select p.hide_name from public.learner_prefs p where p.user_id = auth.uid()), false));
$$;

create or replace function public.set_challenge_email(p_on boolean)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := auth.uid(); v_token text; v_prev timestamptz; v_email text;
begin
  if v_uid is null then raise exception 'Please sign in' using errcode = '42501'; end if;
  if not coalesce(p_on, false) then
    insert into public.learner_prefs (user_id, challenge_email) values (v_uid, 'off')
    on conflict (user_id) do update set challenge_email = 'off', updated_at = now();
    delete from private.email_tokens where user_id = v_uid;
    delete from private.email_outbox where user_id = v_uid and status = 'queued';
    return public.my_challenge_email();
  end if;
  if not private.email_ready() then raise exception 'Challenge emails are not available yet' using errcode = '42501'; end if;
  select u.email into v_email from auth.users u where u.id = v_uid;
  if v_email is null or v_email !~ '^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$' then raise exception 'Your account has no email address' using errcode = '22023'; end if;
  if exists (select 1 from public.learner_prefs p where p.user_id = v_uid and p.challenge_email = 'on') then return public.my_challenge_email(); end if;
  select p.email_requested_at into v_prev from public.learner_prefs p where p.user_id = v_uid;
  if v_prev is not null and v_prev > now() - interval '10 minutes' then
    raise exception 'We sent a confirmation email a few minutes ago. Check your inbox (and spam), or try again in 10 minutes.' using errcode = '22023';
  end if;
  if (select count(*) from private.email_outbox o where o.user_id = v_uid and o.kind = 'confirm' and o.day = private.accra_today()) >= 3 then
    raise exception 'Too many confirmation emails today. Try again tomorrow.' using errcode = '22023';
  end if;
  v_token := translate(encode(extensions.gen_random_bytes(24), 'base64'), '+/=', '-_');
  delete from private.email_tokens where user_id = v_uid;
  insert into private.email_tokens (token_hash, user_id, expires_at) values (encode(extensions.digest(v_token, 'sha256'), 'hex'), v_uid, now() + interval '7 days');
  insert into public.learner_prefs (user_id, challenge_email, email_requested_at) values (v_uid, 'pending', now())
  on conflict (user_id) do update set challenge_email = 'pending', email_requested_at = now(), updated_at = now();
  insert into private.email_outbox (user_id, kind, token) values (v_uid, 'confirm', v_token);
  perform private.email_flush(5);
  return public.my_challenge_email();
end $$;

create or replace function public.email_confirm(p_token text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_uid uuid;
begin
  if p_token is null or p_token !~ '^[A-Za-z0-9_-]{20,100}$' then return jsonb_build_object('ok', false); end if;
  delete from private.email_tokens where token_hash = encode(extensions.digest(p_token, 'sha256'), 'hex') and expires_at > now()
  returning user_id into v_uid;
  if v_uid is null then return jsonb_build_object('ok', false); end if;
  update public.learner_prefs set challenge_email = 'on', email_confirmed_at = now(), updated_at = now() where user_id = v_uid;
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.email_unsubscribe(p_token text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_uid uuid;
begin
  if p_token is null or p_token !~ '^[0-9a-f]{64}$' then return jsonb_build_object('ok', false); end if;
  begin v_uid := (left(p_token, 8) || '-' || substr(p_token, 9, 4) || '-' || substr(p_token, 13, 4) || '-' || substr(p_token, 17, 4) || '-' || substr(p_token, 21, 12))::uuid;
  exception when others then return jsonb_build_object('ok', false); end;
  if private.unsubscribe_token(v_uid) <> p_token then return jsonb_build_object('ok', false); end if;
  update public.learner_prefs set challenge_email = 'off', updated_at = now() where user_id = v_uid;
  delete from private.email_tokens where user_id = v_uid;
  delete from private.email_outbox where user_id = v_uid and status = 'queued';
  return jsonb_build_object('ok', true);
end $$;

-- ---------------------------------------------------------------------------
-- Email queue
-- ---------------------------------------------------------------------------
create or replace function private.email_sent_today()
returns integer language sql stable security definer set search_path = '' as $$
  select count(*)::integer from private.email_outbox where day = private.accra_today() and status in ('sending', 'sent');
$$;

-- Builds the messages for claimed rows (address read from auth.users at send time, never stored).
create or replace function private.email_message(p_row private.email_outbox)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_email text; v_name text; v_app text := private.app_url(); v_unsub text; v_list text := ''; v_html text := ''; r record; v_n integer := 0;
begin
  select u.email, split_part(btrim(coalesce(p.full_name, '')), ' ', 1) into v_email, v_name
    from auth.users u left join public.profiles p on p.id = u.id where u.id = p_row.user_id;
  if v_email is null then return null; end if;
  v_name := coalesce(nullif(v_name, ''), 'there');
  v_unsub := v_app || '/email/unsubscribe?t=' || private.unsubscribe_token(p_row.user_id);
  if p_row.kind = 'confirm' then
    return jsonb_build_object('id', p_row.id, 'to', v_email, 'unsubscribe_url', v_unsub,
      'subject', 'Confirm your ProfJero Edu challenge emails',
      'text', format(E'Hi %s,\n\nYou asked to get an email when your daily challenge opens. To confirm, open this link:\n%s\n\nIf you did not ask for this, ignore this email and nothing will be sent.\n\nProfJero Edu\nStop these emails: %s\n',
        v_name, v_app || '/email/confirm?t=' || p_row.token, v_unsub),
      'html', format('<p>Hi %s,</p><p>You asked to get an email when your daily challenge opens.</p><p><a href="%s" style="display:inline-block;padding:10px 16px;background:#1d4ed8;color:#fff;border-radius:6px;text-decoration:none">Confirm challenge emails</a></p><p>If you did not ask for this, ignore this email and nothing will be sent.</p><p style="color:#666;font-size:12px">ProfJero Edu · <a href="%s">Stop these emails</a></p>',
        private.html_escape(v_name), private.html_escape(v_app || '/email/confirm?t=' || p_row.token), private.html_escape(v_unsub)));
  end if;
  for r in select c.id, c.title, k.name as class_name, c.opens_at, c.closes_at, cardinality(c.question_ids) as n
             from public.daily_challenges c
             join public.class_enrolments e on e.class_id = c.class_id and e.user_id = p_row.user_id and e.status = 'active'
             join public.school_classes k on k.id = c.class_id
            where c.day = p_row.day and not coalesce((select s.emails_off from public.class_challenge_settings s where s.class_id = c.class_id), false)
            order by c.opens_at loop
    v_n := v_n + 1;
    v_list := v_list || format(E'• %s (%s): %s questions, open %s–%s\n  %s\n', r.title, r.class_name, r.n,
      to_char(r.opens_at at time zone 'Africa/Accra', 'HH24:MI'), to_char(r.closes_at at time zone 'Africa/Accra', 'HH24:MI'), v_app || '/learn/challenges/' || r.id);
    v_html := v_html || format('<li><a href="%s"><b>%s</b></a> (%s): %s questions, open %s–%s</li>',
      private.html_escape(v_app || '/learn/challenges/' || r.id), private.html_escape(r.title), private.html_escape(r.class_name), r.n,
      to_char(r.opens_at at time zone 'Africa/Accra', 'HH24:MI'), to_char(r.closes_at at time zone 'Africa/Accra', 'HH24:MI'));
  end loop;
  if v_n = 0 then return null; end if;
  return jsonb_build_object('id', p_row.id, 'to', v_email, 'unsubscribe_url', v_unsub,
    'subject', case when v_n = 1 then 'Today''s challenge is open' else 'Today''s ' || v_n || ' challenges are open' end,
    'text', format(E'Hi %s,\n\nToday''s daily challenge is ready. It is practice: it does not count in your grades.\n\n%s\nGood luck!\nProfJero Edu\n\nYou get this because you turned on challenge emails. Stop them: %s\n', v_name, v_list, v_unsub),
    'html', format('<p>Hi %s,</p><p>Today''s daily challenge is ready. It is practice: it does not count in your grades.</p><ul>%s</ul><p>Good luck!<br>ProfJero Edu</p><p style="color:#666;font-size:12px">You get this because you turned on challenge emails. <a href="%s">Stop these emails</a></p>',
      private.html_escape(v_name), v_html, private.html_escape(v_unsub)));
end $$;

-- Claims up to p_max queued rows within today's cap and hands them to the worker in one request.
create or replace function private.email_flush(p_max integer default 25)
returns integer language plpgsql security definer set search_path = '' as $$
declare v_url text := private.config('api_url'); v_secret text := private.config('worker_secret');
        v_room integer; v_msgs jsonb := '[]'::jsonb; v_m jsonb; r private.email_outbox;
begin
  if v_url is null or v_secret is null or not private.email_ready() then return 0; end if;
  -- rows stuck in "sending" for 10 minutes go back to the queue (at most 3 tries)
  update private.email_outbox set status = case when attempts >= 3 then 'failed' else 'queued' end, error = coalesce(error, 'No reply from the worker')
   where status = 'sending' and claimed_at < now() - interval '10 minutes';
  v_room := least(coalesce(p_max, 25), 25, greatest(0, coalesce(private.limit_value('email', 'platform_day'), 400)::integer - private.email_sent_today()));
  if v_room <= 0 then return 0; end if;
  for r in select * from private.email_outbox o
            where o.status = 'queued' and o.day = private.accra_today()
            order by (o.kind = 'confirm') desc, o.id limit v_room for update skip locked loop
    v_m := private.email_message(r);
    if v_m is null then
      delete from private.email_outbox where id = r.id; -- nothing to say (address gone, or the class turned emails off)
    else
      update private.email_outbox set status = 'sending', attempts = attempts + 1, claimed_at = now() where id = r.id;
      v_msgs := v_msgs || v_m;
    end if;
  end loop;
  if jsonb_array_length(v_msgs) = 0 then return 0; end if;
  perform net.http_post(url := v_url || '/api/email/send', body := jsonb_build_object('messages', v_msgs),
    headers := jsonb_build_object('content-type', 'application/json', 'x-worker-secret', v_secret), timeout_milliseconds := 60000);
  return jsonb_array_length(v_msgs);
end $$;

-- Worker callback with the outcome of each message.
create or replace function public.email_report(p_secret text, p_results jsonb)
returns integer language plpgsql security definer set search_path = '' as $$
declare r jsonb; n integer := 0;
begin
  if not private.worker_secret_ok(p_secret) then raise exception 'Forbidden' using errcode = '42501'; end if;
  for r in select * from jsonb_array_elements(coalesce(p_results, '[]'::jsonb)) loop
    if (r ->> 'ok')::boolean then
      update private.email_outbox set status = 'sent', sent_at = now(), error = null, token = null where id = (r ->> 'id')::bigint and status = 'sending';
      update public.learner_prefs p set last_emailed_at = now() from private.email_outbox o
       where o.id = (r ->> 'id')::bigint and o.kind = 'challenge' and p.user_id = o.user_id;
    else
      update private.email_outbox set status = case when attempts >= 3 then 'failed' else 'queued' end, error = left(r ->> 'error', 300)
       where id = (r ->> 'id')::bigint and status = 'sending';
    end if;
    n := n + 1;
  end loop;
  return n;
end $$;

-- Runs inside the existing 5-minute job: notify at opening time, queue today's emails, send one batch.
create or replace function private.challenge_tick()
returns integer language plpgsql security definer set search_path = '' as $$
declare c record; v_room integer; n integer := 0;
begin
  if not private.feature_enabled('daily_challenges') then return 0; end if;
  -- 1. In-app (and push) notification for every student when a challenge opens.
  for c in select d.* from public.daily_challenges d
            where d.notified_at is null and d.opens_at <= now() and d.closes_at > now() for update skip locked loop
    perform private.notify(e.user_id, 'daily_challenge', 'Today''s challenge is open', c.title || ' · ' || cardinality(c.question_ids) || ' questions, practice only', '/learn/challenges/' || c.id, jsonb_build_object('challenge_id', c.id))
      from public.class_enrolments e where e.class_id = c.class_id and e.status = 'active';
    update public.daily_challenges set notified_at = now() where id = c.id;
    n := n + 1;
  end loop;
  if not private.email_ready() then return n; end if;
  -- 2. Queue today's challenge emails for confirmed learners (opening within 10 minutes, or already open),
  --    up to the room left under today's cap; least recently emailed first.
  v_room := greatest(0, coalesce(private.limit_value('email', 'platform_day'), 400)::integer - private.email_sent_today()
            - (select count(*)::integer from private.email_outbox where day = private.accra_today() and status = 'queued'));
  if v_room > 0 then
    insert into private.email_outbox (user_id, kind, day)
    select p.user_id, 'challenge', private.accra_today()
      from public.learner_prefs p
     where p.challenge_email = 'on'
       and exists (select 1 from public.daily_challenges d
                     join public.class_enrolments e on e.class_id = d.class_id and e.user_id = p.user_id and e.status = 'active'
                    where d.day = private.accra_today() and d.opens_at <= now() + interval '10 minutes' and d.closes_at > now() + interval '1 hour'
                      and not coalesce((select s.emails_off from public.class_challenge_settings s where s.class_id = d.class_id), false))
       and not exists (select 1 from private.email_outbox o where o.user_id = p.user_id and o.kind = 'challenge' and o.day = private.accra_today())
     order by p.last_emailed_at nulls first, p.email_confirmed_at
     limit v_room
    on conflict do nothing;
  end if;
  -- 3. One batch of up to 25 per run (about 300 an hour), within the cap.
  perform private.email_flush(25);
  return n;
end $$;

-- Admin: how the email cap is being used.
create or replace function public.email_overview()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.require_admin();
  return jsonb_build_object('ready', private.email_ready(), 'cap', coalesce(private.limit_value('email', 'platform_day'), 400)::integer,
    'sent_today', (select count(*) from private.email_outbox where day = private.accra_today() and status = 'sent'),
    'queued', (select count(*) from private.email_outbox where day = private.accra_today() and status in ('queued', 'sending')),
    'failed_today', (select count(*) from private.email_outbox where day = private.accra_today() and status = 'failed'),
    'last_error', (select error from private.email_outbox where error is not null order by id desc limit 1),
    'opted_in', (select count(*) from public.learner_prefs where challenge_email = 'on'),
    'pending', (select count(*) from public.learner_prefs where challenge_email = 'pending'),
    'configured', private.config('api_url') is not null and private.config('worker_secret') is not null);
end $$;

-- Lets the worker's /api/email/check refuse everyone but platform admins.
create or replace function public.email_check_allowed()
returns boolean language sql stable security definer set search_path = '' as $$ select private.is_platform_admin() $$;

create or replace function private.cleanup_email()
returns void language sql security definer set search_path = '' as $$
  delete from private.email_outbox where created_at < now() - interval '30 days';
  delete from private.email_tokens where expires_at < now();
  update public.learner_prefs set challenge_email = 'off' where challenge_email = 'pending' and email_requested_at < now() - interval '7 days';
$$;

-- ---------------------------------------------------------------------------
-- Grants
-- ---------------------------------------------------------------------------
revoke execute on function public.schedule_daily_challenge(uuid, date, text, uuid[], uuid, time, time), public.fill_daily_challenges(uuid, uuid, date, integer, integer, boolean, text),
  public.delete_daily_challenge(uuid), public.class_daily_challenges(uuid, date, date), public.set_class_challenge_emails(uuid, boolean),
  public.my_daily_challenges(), public.start_daily_challenge(uuid), public.submit_daily_challenge(uuid, jsonb), public.daily_challenge_result(uuid),
  public.challenge_leaderboard(uuid, date), public.set_hide_name(boolean), public.my_challenge_email(), public.set_challenge_email(boolean),
  public.email_overview(), public.email_check_allowed() from public, anon;
grant execute on function public.schedule_daily_challenge(uuid, date, text, uuid[], uuid, time, time), public.fill_daily_challenges(uuid, uuid, date, integer, integer, boolean, text),
  public.delete_daily_challenge(uuid), public.class_daily_challenges(uuid, date, date), public.set_class_challenge_emails(uuid, boolean),
  public.my_daily_challenges(), public.start_daily_challenge(uuid), public.submit_daily_challenge(uuid, jsonb), public.daily_challenge_result(uuid),
  public.challenge_leaderboard(uuid, date), public.set_hide_name(boolean), public.my_challenge_email(), public.set_challenge_email(boolean),
  public.email_overview(), public.email_check_allowed() to authenticated;
-- Confirm / unsubscribe links work without signing in; the token is the proof.
revoke execute on function public.email_confirm(text), public.email_unsubscribe(text), public.email_report(text, jsonb) from public;
grant execute on function public.email_confirm(text), public.email_unsubscribe(text), public.email_report(text, jsonb) to anon, authenticated;
revoke execute on function private.challenge_tick(), private.email_flush(integer), private.email_message(private.email_outbox), private.cleanup_email(),
  private.unsubscribe_token(uuid), private.challenge_streak(uuid), private.email_sent_today() from public, anon, authenticated;

-- Jobs: piggy-back on the existing 5-minute and nightly jobs (no new schedules).
do $$ begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('profjero-edu-scheduled-posts', '*/5 * * * *', 'select private.publish_scheduled(); select private.challenge_tick()');
    perform cron.schedule('pje-usage-cleanup', '17 2 * * *', 'select private.cleanup_usage_counters(); select private.purge_course_bin(); select private.cleanup_email()');
  end if;
exception when others then raise notice 'challenge jobs not updated: %', sqlerrm;
end $$;
