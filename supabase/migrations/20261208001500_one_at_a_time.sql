-- Phase 1.8b · One question at a time, behind features.quiz_integrity (off by default).
-- * The teacher picks the delivery on the assessment's integrity settings:
--     delivery: 'all_at_once' (default) or 'one_at_a_time'; instant_feedback: show right/wrong after each answer.
--   The platform admin chooses which modes teachers may use and the default (integrity.defaults:
--   allowed_delivery, delivery). The attempt keeps a copy at start, so its mode never changes mid-quiz.
-- * One at a time: the server accepts an answer only for the current question (answer_current), marks it,
--   locks it and returns the next question in the same request. get_attempt gives the student only the
--   questions answered so far and the current one. No going back.
-- * The current question's typed answer is still saved as a draft (save_progress), so when time runs out
--   whatever is typed is submitted with the attempt.
-- * Waiting offline for the next question: the wait is added back to the timer (at most 10 minutes per
--   attempt, never more than the time since the last answer) and shown on the teacher's timeline as a
--   network issue. It never counts against the student.
-- * Switch off: every attempt behaves as "all at once", as before.

-- ---------------------------------------------------------------------------
-- A. Settings.
create or replace function private.clean_integrity(p jsonb, p_defaults boolean default false)
returns jsonb language plpgsql immutable set search_path = '' as $$
declare k text; v_out jsonb := '{}'::jsonb; n numeric; v_allowed jsonb;
begin
  if p is null or p = 'null'::jsonb then return '{}'::jsonb; end if;
  if jsonb_typeof(p) <> 'object' then raise exception 'Integrity settings must be an object' using errcode = '22023'; end if;
  for k in select jsonb_object_keys(p) loop
    if k not in ('pool_size', 'block_copy', 'watermark', 'fullscreen', 'hide_on_leave', 'leave_limit', 'on_limit',
                 'delivery', 'instant_feedback', 'allowed_delivery') then
      raise exception 'Unknown integrity setting %', k using errcode = '22023';
    end if;
  end loop;
  foreach k in array array['block_copy', 'watermark', 'fullscreen', 'hide_on_leave', 'instant_feedback'] loop
    if p ? k then
      if jsonb_typeof(p -> k) <> 'boolean' then raise exception 'Integrity setting % must be on or off', k using errcode = '22023'; end if;
      v_out := v_out || jsonb_build_object(k, p -> k);
    end if;
  end loop;
  if p ? 'leave_limit' then
    if jsonb_typeof(p -> 'leave_limit') <> 'number' then raise exception 'Leave limit must be a number' using errcode = '22023'; end if;
    n := (p ->> 'leave_limit')::numeric;
    if n <> trunc(n) or n < 1 or n > 20 then raise exception 'Leave limit must be a whole number from 1 to 20' using errcode = '22023'; end if;
    v_out := v_out || jsonb_build_object('leave_limit', n::integer);
  end if;
  if p ? 'on_limit' then
    if coalesce(p ->> 'on_limit', '') not in ('warn', 'submit') then raise exception 'At the limit: choose warn or submit' using errcode = '22023'; end if;
    v_out := v_out || jsonb_build_object('on_limit', p ->> 'on_limit');
  end if;
  if p ? 'delivery' then
    if coalesce(p ->> 'delivery', '') not in ('all_at_once', 'one_at_a_time') then
      raise exception 'Delivery must be all at once or one question at a time' using errcode = '22023';
    end if;
    v_out := v_out || jsonb_build_object('delivery', p ->> 'delivery');
  end if;
  -- Which modes teachers may choose: a platform default only (a teacher's copy of it is ignored).
  if p ? 'allowed_delivery' and p_defaults then
    v_allowed := p -> 'allowed_delivery';
    if jsonb_typeof(v_allowed) <> 'array' or jsonb_array_length(v_allowed) not between 1 and 2
       or exists (select 1 from jsonb_array_elements(v_allowed) x where jsonb_typeof(x) <> 'string' or x #>> '{}' not in ('all_at_once', 'one_at_a_time'))
       or (select count(distinct x) from jsonb_array_elements(v_allowed) x) <> jsonb_array_length(v_allowed) then
      raise exception 'Allowed delivery: choose all at once, one at a time, or both' using errcode = '22023';
    end if;
    if not (v_allowed ? coalesce(v_out ->> 'delivery', 'all_at_once')) then
      raise exception 'The default delivery must be one of the allowed ones' using errcode = '22023';
    end if;
    v_out := v_out || jsonb_build_object('allowed_delivery', v_allowed);
  end if;
  if p ? 'pool_size' and jsonb_typeof(p -> 'pool_size') <> 'null' then
    if p_defaults then raise exception 'Question pools are set on each assessment, not as a default' using errcode = '22023'; end if;
    if jsonb_typeof(p -> 'pool_size') <> 'number' then raise exception 'Pool size must be a number' using errcode = '22023'; end if;
    n := (p ->> 'pool_size')::numeric;
    if n <> trunc(n) or n < 1 or n > 500 then raise exception 'Pool size must be a whole number from 1 to 500' using errcode = '22023'; end if;
    v_out := v_out || jsonb_build_object('pool_size', n::integer);
  end if;
  return v_out;
end $$;
revoke execute on function private.clean_integrity(jsonb, boolean) from public, anon, authenticated;

-- The settings in force for an assessment, or null while the switch is off. A mode the admin no longer
-- allows falls back to the platform default.
create or replace function private.integrity_settings(p_assessment uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_d jsonb; v jsonb; v_allowed jsonb;
begin
  if not private.feature_enabled('quiz_integrity') then return null; end if;
  select coalesce(s.value, '{}'::jsonb) - 'pool_size' into v_d from public.platform_settings s where s.key = 'integrity.defaults';
  v_d := coalesce(v_d, '{}'::jsonb);
  v_allowed := coalesce(v_d -> 'allowed_delivery', '["all_at_once", "one_at_a_time"]'::jsonb);
  select '{"block_copy": false, "watermark": false, "fullscreen": false, "hide_on_leave": false, "leave_limit": 3, "on_limit": "warn",
           "delivery": "all_at_once", "instant_feedback": false}'::jsonb || (v_d - 'allowed_delivery') || (a.integrity - 'allowed_delivery')
  into v from public.assessments a where a.id = p_assessment;
  if v is null then return null; end if;
  if not (v_allowed ? (v ->> 'delivery')) then
    v := v || jsonb_build_object('delivery', case when v_allowed ? (v_d ->> 'delivery') then v_d ->> 'delivery' else v_allowed ->> 0 end);
  end if;
  return v;
end $$;
revoke execute on function private.integrity_settings(uuid) from public, anon, authenticated;

-- Admins may now include the delivery choices in the defaults.
update public.platform_settings
set value = value || '{"delivery": "all_at_once", "instant_feedback": false, "allowed_delivery": ["all_at_once", "one_at_a_time"]}'::jsonb
where key = 'integrity.defaults' and not (value ? 'allowed_delivery');

-- ---------------------------------------------------------------------------
-- B. The attempt's place and the offline time added back.
alter table public.assessment_attempts add column if not exists current_q smallint not null default 0 check (current_q between 0 and 500);
alter table public.assessment_attempts add column if not exists offline_credit_seconds smallint not null default 0 check (offline_credit_seconds between 0 and 600);
alter table public.assessment_attempts add column if not exists last_answer_at timestamptz;

-- 'one_at_a_time' while the attempt was started in that mode and the switch is still on.
create or replace function private.attempt_one_at_a_time(p_attempt uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select coalesce(private.attempt_integrity(p_attempt) ->> 'delivery', 'all_at_once') = 'one_at_a_time';
$$;
revoke execute on function private.attempt_one_at_a_time(uuid) from public, anon, authenticated;

-- One question as the student sees it (same shape as get_attempt).
create or replace function private.attempt_question(p_attempt uuid, p_question uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
      'id', q.id, 'type', q.type, 'prompt', q.prompt, 'marks', coalesce(aq.marks_override, q.marks),
      'options', (
        select coalesce(jsonb_agg(jsonb_build_object('id', o.id, 'label', o.label)
          order by case when a.shuffle_options then md5(p_attempt::text || o.id::text) else lpad(o.position::text, 6, '0') end), '[]'::jsonb)
        from public.question_options o where o.question_id = q.id),
      'data', case q.type
        when 'matching' then jsonb_build_object(
          'left', coalesce(q.data -> 'left', '[]'::jsonb),
          'right', (select coalesce(jsonb_agg(r order by md5(p_attempt::text || (r ->> 'id'))), '[]'::jsonb) from jsonb_array_elements(coalesce(q.data -> 'right', '[]'::jsonb)) r))
        when 'ordering' then jsonb_build_object(
          'items', (select coalesce(jsonb_agg(r order by md5(p_attempt::text || (r ->> 'id'))), '[]'::jsonb) from jsonb_array_elements(coalesce(q.data -> 'items', '[]'::jsonb)) r))
        else '{}'::jsonb end,
      'response', coalesce(aa.response, '{}'::jsonb))
  from public.assessment_attempts t
  join public.assessments a on a.id = t.assessment_id
  join public.questions q on q.id = p_question
  join public.assessment_questions aq on aq.assessment_id = a.id and aq.question_id = q.id
  left join public.attempt_answers aa on aa.attempt_id = t.id and aa.question_id = q.id
  where t.id = p_attempt;
$$;
revoke execute on function private.attempt_question(uuid, uuid) from public, anon, authenticated;

-- Right/wrong for an answered question, as far as the teacher allows (explanation; the answer only
-- when "show correct answers" is on). Null when instant feedback is off.
create or replace function private.instant_feedback(p_attempt uuid, p_question uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  select case when coalesce((t.integrity ->> 'instant_feedback')::boolean, false) then
    jsonb_build_object('is_correct', aa.is_correct, 'needs_manual', coalesce(aa.needs_manual, false), 'explanation', q.explanation)
    || case when a.show_correct_answers then jsonb_build_object('answer_key', (select k.answer from public.question_answer_keys k where k.question_id = q.id)) else '{}'::jsonb end
  end
  from public.assessment_attempts t
  join public.assessments a on a.id = t.assessment_id
  join public.questions q on q.id = p_question
  left join public.attempt_answers aa on aa.attempt_id = t.id and aa.question_id = q.id
  where t.id = p_attempt;
$$;
revoke execute on function private.instant_feedback(uuid, uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- C. Only the current question can be saved in this mode (earlier ones are locked, later ones unseen).
create or replace function public.save_answer(p_attempt uuid, p_question uuid, p_response jsonb)
returns timestamptz language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := private.require_user();
  v_t public.assessment_attempts;
begin
  select * into v_t from public.assessment_attempts where id = p_attempt;
  if not found or v_t.user_id <> v_uid then raise exception 'Attempt not found' using errcode = '42501'; end if;
  if v_t.status <> 'in_progress' then raise exception 'This attempt has already been submitted' using errcode = 'P0001'; end if;
  if v_t.deadline_at is not null and now() > v_t.deadline_at + interval '30 seconds' then
    perform private.finalize_attempt(p_attempt, true);
    raise exception 'Time is up — your attempt was submitted automatically' using errcode = 'P0001';
  end if;
  if not (p_question = any (v_t.question_order)) then raise exception 'Question is not part of this attempt' using errcode = '22023'; end if;
  if private.attempt_one_at_a_time(p_attempt) and p_question is distinct from v_t.question_order[v_t.current_q + 1] then
    raise exception 'This question is closed' using errcode = '22023';
  end if;
  if jsonb_typeof(p_response) <> 'object' then raise exception 'Invalid response' using errcode = '22023'; end if;
  insert into public.attempt_answers (attempt_id, question_id, response, updated_at)
  values (p_attempt, p_question, p_response, now())
  on conflict (attempt_id, question_id) do update set response = excluded.response, updated_at = now();
  return now();
end $$;

-- Batched saves from the phone: in this mode, drafts for anything but the current question are ignored
-- (e.g. a draft still waiting on the phone after its question was answered).
create or replace function public.save_answers(p_attempt uuid, p_answers jsonb)
returns timestamptz language plpgsql security definer set search_path = '' as $$
declare r record; v_one boolean; v_current uuid;
begin
  perform private.require_user();
  if jsonb_typeof(p_answers) <> 'object' then raise exception 'Invalid answers' using errcode = '22023'; end if;
  if (select count(*) from jsonb_object_keys(p_answers)) > 200 then raise exception 'Too many answers in one batch' using errcode = '22023'; end if;
  v_one := private.attempt_one_at_a_time(p_attempt);
  if v_one then
    select t.question_order[t.current_q + 1] into v_current from public.assessment_attempts t where t.id = p_attempt;
  end if;
  for r in select key, value from jsonb_each(p_answers) loop
    if r.key !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then raise exception 'Invalid question' using errcode = '22023'; end if;
    if v_one and r.key::uuid is distinct from v_current then continue; end if;
    perform public.save_answer(p_attempt, r.key::uuid, r.value); -- same checks: owner, in progress, server deadline
  end loop;
  return now();
end $$;
revoke execute on function public.save_answers(uuid, jsonb) from public, anon;
grant execute on function public.save_answers(uuid, jsonb) to authenticated;

-- ---------------------------------------------------------------------------
-- D. Answer the current question: mark it, lock it and get the next one, in one request.
create or replace function public.answer_current(p_attempt uuid, p_question uuid, p_response jsonb,
  p_events jsonb default '[]'::jsonb, p_offline_seconds integer default 0)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := private.require_user();
  v_t public.assessment_attempts;
  v_total integer;
  v_credit integer := 0;
  v_g record;
  v_save jsonb;
  v_next uuid;
  v_answered uuid;
begin
  if p_response is null or jsonb_typeof(p_response) <> 'object' then raise exception 'Invalid response' using errcode = '22023'; end if;
  if pg_column_size(p_response) > 20000 then raise exception 'This answer is too long' using errcode = '22023'; end if;
  select * into v_t from public.assessment_attempts where id = p_attempt for update;
  if not found or v_t.user_id <> v_uid then raise exception 'Attempt not found' using errcode = '42501'; end if;
  if not private.attempt_one_at_a_time(p_attempt) then
    raise exception 'This quiz shows all questions at once' using errcode = '22023';
  end if;
  v_total := cardinality(v_t.question_order);
  if v_t.status <> 'in_progress' then
    return jsonb_build_object('closed', true, 'message', 'This attempt has already been submitted');
  end if;

  -- A resend of the answer the server already took (the reply was lost on the way back): same reply again.
  if v_t.current_q > 0 and p_question = v_t.question_order[v_t.current_q] then
    v_answered := p_question;
  else
    if p_question is distinct from v_t.question_order[v_t.current_q + 1] then
      raise exception 'This question is closed' using errcode = '22023';
    end if;

    -- Time spent waiting offline for the next question goes back on the timer (max 10 min per attempt,
    -- and never more than the time since the last answer). Shown to the teacher as a network issue.
    if coalesce(p_offline_seconds, 0) >= 5 and v_t.deadline_at is not null and v_t.offline_credit_seconds < 600 then
      v_credit := least(p_offline_seconds, 600 - v_t.offline_credit_seconds,
        greatest(0, floor(extract(epoch from now() - coalesce(v_t.last_answer_at, v_t.started_at))))::integer);
      if v_credit > 0 then
        update public.assessment_attempts set deadline_at = deadline_at + make_interval(secs => v_credit),
          offline_credit_seconds = offline_credit_seconds + v_credit where id = p_attempt
        returning * into v_t;
        insert into public.attempt_events (attempt_id, type, started_at, seconds, counts, detail, question_no)
        values (p_attempt, 'offline', now() - make_interval(secs => v_credit), v_credit, false,
          format('Waiting for the next question · %s added to the timer',
            case when v_credit >= 60 then format('%s min %s s', v_credit / 60, v_credit % 60) else format('%s s', v_credit) end),
          least(v_t.current_q + 1, 500));
      end if;
    end if;

    if v_t.deadline_at is not null and now() > v_t.deadline_at + interval '30 seconds' then
      -- Too late: the draft already on the server is what gets submitted.
      perform private.finalize_attempt(p_attempt, true);
      return jsonb_build_object('closed', true, 'message', 'Time is up — your attempt was submitted automatically');
    end if;

    insert into public.attempt_answers (attempt_id, question_id, response, updated_at)
    values (p_attempt, p_question, p_response, now())
    on conflict (attempt_id, question_id) do update set response = excluded.response, updated_at = now();
    select * into v_g from private.grade_response(
      (select q.type from public.questions q where q.id = p_question), p_response,
      coalesce((select k.answer from public.question_answer_keys k where k.question_id = p_question), '{}'::jsonb),
      private.question_marks(v_t.assessment_id, p_question));
    update public.attempt_answers set awarded_marks = v_g.awarded, is_correct = v_g.correct, needs_manual = v_g.manual,
      graded_at = case when v_g.manual then null else now() end
    where attempt_id = p_attempt and question_id = p_question;
    update public.assessment_attempts set current_q = current_q + 1, last_answer_at = now() where id = p_attempt
    returning * into v_t;
    v_answered := p_question;
  end if;

  -- Events ride along (leave limit and all, as in save_progress).
  if p_events is not null and jsonb_typeof(p_events) = 'array' and jsonb_array_length(p_events) > 0 then
    v_save := public.save_progress(p_attempt, '{}'::jsonb, p_events);
    if coalesce((v_save ->> 'submitted')::boolean, false) then
      return jsonb_build_object('closed', true, 'submitted', true, 'message', v_save ->> 'message');
    end if;
  end if;

  v_next := case when v_t.current_q < v_total then v_t.question_order[v_t.current_q + 1] end;
  return jsonb_build_object(
    'closed', false,
    'current', v_t.current_q,
    'total', v_total,
    'question', case when v_next is not null then private.attempt_question(p_attempt, v_next) end,
    'feedback', private.instant_feedback(p_attempt, v_answered),
    'deadline_at', v_t.deadline_at,
    'credit_seconds', v_t.offline_credit_seconds,
    'added_seconds', v_credit,
    'server_now', now(),
    'leaves', coalesce((v_save ->> 'leaves')::integer, null));
end $$;
revoke execute on function public.answer_current(uuid, uuid, jsonb, jsonb, integer) from public, anon;
grant execute on function public.answer_current(uuid, uuid, jsonb, jsonb, integer) to authenticated;

-- ---------------------------------------------------------------------------
-- E. get_attempt: in this mode the student gets only the questions answered so far and the current one,
--    with right/wrong on the answered ones when the teacher allows it.
alter function public.get_attempt(uuid) rename to get_attempt_penalties;
alter function public.get_attempt_penalties(uuid) set schema private;
revoke execute on function private.get_attempt_penalties(uuid) from public, anon, authenticated;

create function public.get_attempt(p_attempt uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v jsonb; v_t public.assessment_attempts; v_qs jsonb;
begin
  v := private.get_attempt_penalties(p_attempt);
  select * into v_t from public.assessment_attempts where id = p_attempt;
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

-- submit_attempt returns get_attempt, which now resolves to the wrapper above (looked up by name at run time).
