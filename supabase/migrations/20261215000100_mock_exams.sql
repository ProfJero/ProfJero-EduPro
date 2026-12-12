-- Phase 2.6 · Mock exams, behind features.mock_exams (off by default).
--  * Sections: assessments.sections is a list of up to 6 sections {title, instructions, pool_size, best}. Each
--    question is placed in a section (assessment_questions.section, 1-based; missing = section 1).
--    - pool_size: each student gets that many questions drawn at random from the section (e.g. 40 of 80).
--    - best: "answer any N" — only the student's best N marked answers in that section count, and the section
--      is out of its N highest-mark questions.
--    Results keep a subtotal per section (assessment_results.section_scores).
--  * Mock exams (assessments.mock): always an Exam, one attempt, results not shown straight away, and a time
--    limit is needed to publish. The timer hands in automatically when time runs out. The offline time credit
--    (at most 10 minutes) stays: network problems never count against a student.
--  * Results release date (assessments.results_release_at): results open by themselves at that time (the
--    release check compares with the clock; no new job). The existing hourly job tells students.
--  * The Mock grade (A1–F9) is worked out from the percentage where it is shown.
-- Stored settings and switches are not touched.

insert into public.platform_settings (key, value, is_public, description) values
  ('features.mock_exams', 'false'::jsonb, true, 'Phase 2.6 · Mock exams: sections with their own question pools, "answer any N", strict timer, results on a set date, Mock grade')
on conflict (key) do nothing;

alter table public.assessments add column if not exists mock boolean not null default false;
alter table public.assessments add column if not exists sections jsonb not null default '[]'::jsonb;
alter table public.assessments add column if not exists results_release_at timestamptz;
alter table public.assessments drop constraint if exists assessments_sections_size;
alter table public.assessments add constraint assessments_sections_size check (jsonb_typeof(sections) = 'array' and pg_column_size(sections) < 12000);
alter table public.assessment_questions add column if not exists section smallint check (section is null or section between 1 and 6);
alter table public.assessment_results add column if not exists section_scores jsonb;

-- Clean and check a sections list.
create or replace function private.clean_sections(p jsonb)
returns jsonb language plpgsql immutable set search_path = '' as $$
declare s jsonb; v_out jsonb := '[]'::jsonb; t text; ins text; pool integer; best integer;
begin
  if p is null or jsonb_typeof(p) <> 'array' then return '[]'::jsonb; end if;
  if jsonb_array_length(p) > 6 then raise exception 'An exam can have at most 6 sections' using errcode = '22023'; end if;
  for s in select value from jsonb_array_elements(p) loop
    if jsonb_typeof(s) <> 'object' then raise exception 'Each section needs a title' using errcode = '22023'; end if;
    t := btrim(coalesce(s ->> 'title', ''));
    if char_length(t) not between 1 and 80 then raise exception 'Each section needs a title (up to 80 characters)' using errcode = '22023'; end if;
    ins := left(btrim(coalesce(s ->> 'instructions', '')), 1500);
    pool := case when jsonb_typeof(s -> 'pool_size') = 'number' then (s ->> 'pool_size')::numeric::integer end;
    best := case when jsonb_typeof(s -> 'best') = 'number' then (s ->> 'best')::numeric::integer end;
    if pool is not null and pool not between 1 and 500 then raise exception 'A section pool must be between 1 and 500 questions' using errcode = '22023'; end if;
    if best is not null and best not between 1 and 50 then raise exception '"Answer any" must be between 1 and 50' using errcode = '22023'; end if;
    v_out := v_out || jsonb_build_array(jsonb_build_object('title', t, 'instructions', ins, 'pool_size', pool, 'best', best));
  end loop;
  return v_out;
end $$;

create or replace function private.guard_mock_settings()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  new.sections := private.clean_sections(new.sections);
  if (tg_op = 'INSERT' and (new.mock or jsonb_array_length(new.sections) > 0 or new.results_release_at is not null))
     or (tg_op = 'UPDATE' and (new.mock is distinct from old.mock or new.sections is distinct from old.sections
                               or new.results_release_at is distinct from old.results_release_at)) then
    if not (private.feature_enabled('mock_exams') or private.is_platform_admin()) then
      raise exception 'Mock exams are not available yet' using errcode = '42501';
    end if;
  end if;
  if new.mock then
    new.kind := 'exam';
    new.max_attempts := 1;
    if new.results_visibility = 'immediate' then new.results_visibility := 'manual'; end if;
    if new.status = 'published' and new.duration_minutes is null then
      raise exception 'A mock exam needs a time limit before it is published' using errcode = '22023';
    end if;
  end if;
  return new;
end $$;
drop trigger if exists assessments_mock_guard on public.assessments;
create trigger assessments_mock_guard before insert or update on public.assessments for each row execute function private.guard_mock_settings();

-- Results open at the release date by themselves.
create or replace function private.results_released(p_assessment uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.assessments a where a.id = p_assessment and (
      a.results_released
      or a.results_visibility = 'immediate'
      or (a.results_visibility = 'after_close' and a.closes_at is not null and a.closes_at <= now())
      or (a.results_release_at is not null and a.results_release_at <= now())
    )
  );
$$;

-- The hourly job also tells students when a release date has passed.
create or replace function private.notify_closed_results()
returns integer language plpgsql security definer set search_path = '' as $$
declare v_n integer;
begin
  insert into public.notifications (user_id, type, title, body, link, data)
  select distinct on (t.user_id, a.id) t.user_id, 'results_released', 'Results released: ' || left(a.title, 100), 'Tap to see your score and feedback.',
    '/learn/assessments/attempt/' || t.id, jsonb_build_object('assessment_id', a.id)
  from public.assessments a
  join public.assessment_attempts t on t.assessment_id = a.id and t.status <> 'in_progress'
  where not a.results_released
    and ((a.results_visibility = 'after_close' and a.closes_at between now() - interval '3 days' and now())
      or (a.results_release_at between now() - interval '3 days' and now()))
    and not exists (select 1 from public.notifications n where n.user_id = t.user_id and n.type = 'results_released'
                    and (n.data ->> 'assessment_id' = a.id::text or n.link like '%/attempt/' || t.id::text))
  order by t.user_id, a.id, t.submitted_at desc nulls last;
  get diagnostics v_n = row_count;
  return v_n;
end $$;
revoke execute on function private.notify_closed_results() from public, anon, authenticated;

-- Starting an attempt: as before; with sections, questions stay in section order and each section draws its own pool.
create or replace function public.start_attempt(p_assessment uuid)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := private.require_user();
  v_a public.assessments;
  v_open public.assessment_attempts;
  v_g record;
  v_close timestamptz;
  v_count integer;
  v_order uuid[];
  v_pick uuid[];
  v_s jsonb;
  v_pool integer;
  v_id uuid;
  v_n integer;
  v_k integer;
  v_sec uuid[];
begin
  select * into v_a from public.assessments where id = p_assessment;
  if not found or not private.can_take_assessment(p_assessment) then
    raise exception 'This assessment is not available to you' using errcode = '42501';
  end if;
  select * into v_open from public.assessment_attempts where assessment_id = p_assessment and user_id = v_uid and status = 'in_progress';
  if found then
    if v_open.deadline_at is not null and now() > v_open.deadline_at then
      perform private.finalize_attempt(v_open.id, true);
    else
      return v_open.id;
    end if;
  end if;
  select * into v_g from private.grant_summary(p_assessment, v_uid);
  v_close := case when v_a.closes_at is null then null else greatest(v_a.closes_at, coalesce(v_g.close_at, v_a.closes_at)) end;
  if v_a.opens_at is not null and now() < v_a.opens_at then raise exception 'This assessment has not opened yet' using errcode = 'P0001'; end if;
  if v_close is not null and now() >= v_close then raise exception 'This assessment has closed' using errcode = 'P0001'; end if;
  select count(*) into v_count from public.assessment_attempts where assessment_id = p_assessment and user_id = v_uid;
  if v_count >= v_a.max_attempts + v_g.extra then
    raise exception 'You have used all % attempt(s)', greatest(v_a.max_attempts + v_g.extra, 0) using errcode = 'P0001';
  end if;
  v_s := private.integrity_settings(p_assessment);
  v_n := jsonb_array_length(v_a.sections);
  if v_n > 0 then
    v_order := '{}';
    for v_k in 1..v_n loop
      v_sec := array(
        select aq.question_id from public.assessment_questions aq
         where aq.assessment_id = p_assessment and least(greatest(coalesce(aq.section, 1), 1), v_n) = v_k
         order by case when v_a.shuffle_questions then random() else aq.position end, aq.position);
      v_pool := (v_a.sections -> (v_k - 1) ->> 'pool_size')::integer;
      if v_pool is not null and v_pool < cardinality(v_sec) then
        v_pick := array(select x from unnest(v_sec) x order by random() limit v_pool);
        v_sec := array(select x from unnest(v_sec) with ordinality u(x, n) where x = any (v_pick) order by n);
      end if;
      v_order := v_order || v_sec;
    end loop;
  else
    v_order := array(
      select aq.question_id from public.assessment_questions aq where aq.assessment_id = p_assessment
      order by case when v_a.shuffle_questions then random() else aq.position end, aq.position);
    v_pool := (v_s ->> 'pool_size')::integer;
    if v_pool is not null and v_pool < cardinality(v_order) then
      v_pick := array(select x from unnest(v_order) x order by random() limit v_pool);
      v_order := array(select x from unnest(v_order) with ordinality u(x, n) where x = any (v_pick) order by n);
    end if;
  end if;
  if cardinality(v_order) = 0 then raise exception 'This assessment has no questions yet' using errcode = 'P0001'; end if;
  insert into public.assessment_attempts (assessment_id, user_id, attempt_no, question_order, deadline_at, integrity)
  values (p_assessment, v_uid, v_count + 1, v_order,
    case when v_a.duration_minutes is not null or v_close is not null then
      least(coalesce(now() + make_interval(mins => v_a.duration_minutes + coalesce(v_g.extra_minutes, 0)), 'infinity'::timestamptz), coalesce(v_close, 'infinity'::timestamptz))
    end,
    v_s - 'pool_size')
  returning id into v_id;
  return v_id;
end $$;

-- Section totals for one attempt: [{score, max}] in section order; "answer any N" keeps the best N.
create or replace function private.section_scores(p_attempt uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  with t as (select * from public.assessment_attempts where id = p_attempt),
  a as (select s.* from public.assessments s join t on t.assessment_id = s.id),
  x as (
    select least(greatest(coalesce(aq.section, 1), 1), jsonb_array_length(a.sections)) as sec,
           coalesce(aq.marks_override, q.marks) as mx, coalesce(aa.awarded_marks, 0) as aw
      from t cross join a
      cross join unnest(t.question_order) qid
      join public.assessment_questions aq on aq.assessment_id = a.id and aq.question_id = qid
      join public.questions q on q.id = qid
      left join public.attempt_answers aa on aa.attempt_id = t.id and aa.question_id = qid
     where jsonb_array_length(a.sections) > 0),
  r as (
    select sec, mx, aw,
           row_number() over (partition by sec order by aw desc, mx desc) as rn_aw,
           row_number() over (partition by sec order by mx desc) as rn_mx
      from x),
  s as (
    select r.sec,
           sum(r.aw) filter (where b.best is null or r.rn_aw <= b.best) as score,
           sum(r.mx) filter (where b.best is null or r.rn_mx <= b.best) as max
      from r cross join a
      cross join lateral (select (a.sections -> (r.sec - 1) ->> 'best')::integer as best) b
     group by r.sec)
  select case when not exists (select 1 from a where jsonb_array_length(a.sections) > 0) then null else
    (select coalesce(jsonb_agg(jsonb_build_object('section', g, 'score', coalesce(s.score, 0), 'max', coalesce(s.max, 0)) order by g), '[]'::jsonb)
       from a cross join generate_series(1, jsonb_array_length(a.sections)) g left join s on s.sec = g) end;
$$;
revoke execute on function private.section_scores(uuid) from public, anon, authenticated;

-- Scores: as before (penalties included); with sections, the total is the sum of the section totals.
create or replace function private.refresh_result(p_attempt uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_t public.assessment_attempts;
  v_a public.assessments;
  v_max numeric;
  v_raw numeric;
  v_score numeric;
  v_pending boolean;
  v_pct numeric;
  v_zero boolean;
  v_deduct numeric;
  v_sections jsonb;
begin
  select * into v_t from public.assessment_attempts where id = p_attempt;
  if v_t.status = 'void' or v_t.not_counted then return; end if;
  select * into v_a from public.assessments where id = v_t.assessment_id;
  v_sections := private.section_scores(p_attempt);
  if v_sections is not null then
    select coalesce(sum((s ->> 'max')::numeric), 0), coalesce(sum((s ->> 'score')::numeric), 0) into v_max, v_raw from jsonb_array_elements(v_sections) s;
  else
    select coalesce(sum(coalesce(aq.marks_override, q.marks)), 0) into v_max
      from unnest(v_t.question_order) qid join public.assessment_questions aq on aq.question_id = qid and aq.assessment_id = v_a.id
      join public.questions q on q.id = qid;
    select coalesce(sum(awarded_marks), 0) into v_raw from public.attempt_answers where attempt_id = p_attempt;
  end if;
  select coalesce(bool_or(needs_manual and awarded_marks is null), false) into v_pending from public.attempt_answers where attempt_id = p_attempt;
  select coalesce(bool_or(p.kind = 'zero'), false), coalesce(sum(p.marks) filter (where p.kind = 'deduct'), 0)
    into v_zero, v_deduct from public.attempt_penalties p where p.attempt_id = p_attempt and p.undone_at is null;
  v_score := case when v_zero then 0 else greatest(0, v_raw - v_deduct) end;
  v_pct := case when v_max = 0 then 0 else round(100 * v_score / v_max, 2) end;
  insert into public.assessment_results (attempt_id, assessment_id, user_id, score, max_score, percentage, passed, pending_manual, graded_at, raw_score, section_scores)
  values (p_attempt, v_a.id, v_t.user_id, v_score, v_max, v_pct, (not v_pending and v_pct >= v_a.pass_mark_pct), v_pending, now(),
          case when v_zero or v_deduct > 0 then v_raw end, v_sections)
  on conflict (attempt_id) do update set score = excluded.score, max_score = excluded.max_score, percentage = excluded.percentage,
    passed = excluded.passed, pending_manual = excluded.pending_manual, graded_at = now(), raw_score = excluded.raw_score,
    section_scores = excluded.section_scores;
  update public.assessment_attempts set status = case when v_pending then 'submitted' else 'graded' end where id = p_attempt;
  if v_a.course_id is not null and not v_pending then
    perform private.recompute_course_progress(v_t.user_id, v_a.course_id);
  end if;
end $$;

-- get_attempt: the 1.8e version, kept as is ...
create or replace function private.get_attempt_paged(p_attempt uuid)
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
revoke execute on function private.get_attempt_paged(uuid) from public, anon, authenticated;

-- ... plus, for exams with sections or mocks: the sections (with how many questions this student has in each),
-- each question's section, the release date, and once results are visible the section subtotals.
create or replace function public.get_attempt(p_attempt uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v jsonb; v_a public.assessments; v_t public.assessment_attempts; v_n integer; v_map jsonb; v_qs jsonb;
begin
  v := private.get_attempt_paged(p_attempt);
  select * into v_t from public.assessment_attempts where id = p_attempt;
  select * into v_a from public.assessments where id = v_t.assessment_id;
  v_n := jsonb_array_length(v_a.sections);
  if not v_a.mock and v_n = 0 and v_a.results_release_at is null then return v; end if;
  v := jsonb_set(v, '{assessment}', (v -> 'assessment') || jsonb_build_object('mock', v_a.mock, 'results_release_at', v_a.results_release_at));
  if v_a.mock then
    v := jsonb_set(v, '{attempt}', (v -> 'attempt') || jsonb_build_object('credit_seconds', v_t.offline_credit_seconds));
  end if;
  if v_n > 0 then
    select coalesce(jsonb_object_agg(aq.question_id::text, least(greatest(coalesce(aq.section, 1), 1), v_n)), '{}'::jsonb) into v_map
      from public.assessment_questions aq where aq.assessment_id = v_a.id and aq.question_id = any (v_t.question_order);
    v := jsonb_set(v, '{assessment}', (v -> 'assessment') || jsonb_build_object('sections',
      (select jsonb_agg((s.value - 'pool_size') || jsonb_build_object('section', s.n,
          'count', (select count(*) from jsonb_each_text(v_map) m where m.value::integer = s.n)) order by s.n)
         from jsonb_array_elements(v_a.sections) with ordinality s(value, n))));
    select coalesce(jsonb_agg(q || jsonb_build_object('section', coalesce((v_map ->> (q ->> 'id'))::integer, 1)) order by n), '[]'::jsonb) into v_qs
      from jsonb_array_elements(v -> 'questions') with ordinality x(q, n);
    v := jsonb_set(v, '{questions}', v_qs);
    if jsonb_typeof(v -> 'result') = 'object' then
      v := jsonb_set(v, '{result}', (v -> 'result') || jsonb_build_object('sections',
        (select r.section_scores from public.assessment_results r where r.attempt_id = p_attempt)));
    end if;
  end if;
  return v;
end $$;


-- ---------------------------------------------------------------------------
-- Offline time credit for mocks shown all at once (or in pages). Network problems must never count against a
-- student: the phone covers the questions while the connection is lost and, when it is back, reports how long it
-- was offline. The server adds that back to the timer: at most 10 minutes per attempt (shared with the
-- one-question-at-a-time credit), never more than the time since the server last heard from the phone, and only
-- if that last contact was before the deadline. The credit is applied before the answers are saved, so answers
-- kept on the phone during the outage are not refused as late.
alter function public.save_progress(uuid, jsonb, jsonb) rename to save_progress_live;
alter function public.save_progress_live(uuid, jsonb, jsonb) set schema private;
revoke execute on function private.save_progress_live(uuid, jsonb, jsonb) from public, anon, authenticated;

create function public.save_progress(p_attempt uuid, p_answers jsonb default '{}'::jsonb, p_events jsonb default '[]'::jsonb,
  p_offline_seconds integer default 0)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := private.require_user();
  v_t public.assessment_attempts;
  v_mock boolean;
  v_last timestamptz;
  v_credit integer := 0;
  v jsonb;
begin
  select * into v_t from public.assessment_attempts where id = p_attempt;
  if not found or v_t.user_id <> v_uid then raise exception 'Attempt not found' using errcode = '42501'; end if;
  select coalesce(a.mock, false) into v_mock from public.assessments a where a.id = v_t.assessment_id;
  v_last := greatest(v_t.started_at, v_t.last_seen_at, v_t.last_answer_at);
  if v_mock and v_t.status = 'in_progress' and v_t.deadline_at is not null and coalesce(p_offline_seconds, 0) >= 5
     and v_t.offline_credit_seconds < 600 and v_last < v_t.deadline_at and not private.attempt_one_at_a_time(p_attempt) then
    v_credit := least(p_offline_seconds, 600 - v_t.offline_credit_seconds,
      greatest(0, floor(extract(epoch from now() - v_last)))::integer);
    if v_credit > 0 then
      update public.assessment_attempts set deadline_at = deadline_at + make_interval(secs => v_credit),
        offline_credit_seconds = offline_credit_seconds + v_credit where id = p_attempt;
      -- With quiz integrity on, the phone already reports the outage as an event; otherwise note it here for the teacher.
      if private.attempt_integrity(p_attempt) is null then
        insert into public.attempt_events (attempt_id, type, started_at, seconds, counts, detail, question_no)
        values (p_attempt, 'offline', now() - make_interval(secs => v_credit), v_credit, false,
          format('Connection lost · %s added to the timer',
            case when v_credit >= 60 then format('%s min %s s', v_credit / 60, v_credit % 60) else format('%s s', v_credit) end), 1);
      end if;
    end if;
  end if;
  v := private.save_progress_live(p_attempt, p_answers, p_events);
  if v_mock then
    select v || jsonb_build_object('deadline_at', t.deadline_at, 'credit_seconds', t.offline_credit_seconds, 'added_seconds', v_credit)
      into v from public.assessment_attempts t where t.id = p_attempt;
  end if;
  return v;
end $$;
revoke execute on function public.save_progress(uuid, jsonb, jsonb, integer) from public, anon;
grant execute on function public.save_progress(uuid, jsonb, jsonb, integer) to authenticated;
