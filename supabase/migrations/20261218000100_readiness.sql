-- Phase 3.4 · Curriculum and WASSCE readiness, behind features.readiness (off by default).
--  * Teachers tag bank questions and lessons with curriculum sub-strands (up to 3 each). The strand follows
--    from the sub-strand. Tags can also come from the optional "curriculum" column of the CSV question import.
--  * Readiness is calculated when the page is opened, never stored. Per student and question, the latest
--    answer counts, from:
--      - quizzes, tests, exams and mocks, once closed for everyone and the results are released, not "not counted";
--      - daily challenges, once closed (late offline answers do not count);
--      - Revise, but only an answer given at least 2 days (Accra calendar days) after the student last saw that
--        question's correct answer. Otherwise it measures memory, not understanding.
--  * private.readiness_revise keeps, per student and question, when the answer was last shown in Revise and the
--    latest Revise answer that counts. One small row per question a student has revised.
-- Stored settings and switches are not touched.

insert into public.platform_settings (key, value, is_public, description) values
  ('features.readiness', 'false'::jsonb, true, 'Phase 3.4 · Curriculum tags and readiness by strand')
on conflict (key) do nothing;

-- ---------------------------------------------------------------------------
-- Question tags (lessons already have public.lesson_curriculum_links)
-- ---------------------------------------------------------------------------
create table if not exists public.question_curriculum_links (
  question_id uuid not null references public.questions (id) on delete cascade,
  item_id uuid not null references public.curriculum_items (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (question_id, item_id)
);
create index if not exists question_curriculum_item_idx on public.question_curriculum_links (item_id);
alter table public.question_curriculum_links enable row level security;
drop policy if exists qcl_read on public.question_curriculum_links;
create policy qcl_read on public.question_curriculum_links for select to authenticated
  using (exists (select 1 from public.questions q where q.id = question_id and private.can_access_bank(q.bank_id)));
drop policy if exists qcl_write on public.question_curriculum_links;
create policy qcl_write on public.question_curriculum_links for all to authenticated
  using (exists (select 1 from public.questions q where q.id = question_id and private.can_access_bank(q.bank_id)))
  with check (exists (select 1 from public.questions q where q.id = question_id and private.can_access_bank(q.bank_id)));
revoke all on public.question_curriculum_links from anon, authenticated;
grant select, insert, delete on public.question_curriculum_links to authenticated;

-- Every new tag: switch on, an approved sub-strand, at most 3 per question or lesson.
create or replace function private.trg_curriculum_tag_guard()
returns trigger language plpgsql security definer set search_path = '' as $$
declare v_n integer;
begin
  if not private.feature_enabled('readiness') then
    raise exception 'Curriculum tags are not switched on yet' using errcode = '42501';
  end if;
  if not exists (select 1 from public.curriculum_items i where i.id = new.item_id and i.kind = 'sub_strand' and i.status = 'approved') then
    raise exception 'Choose a sub-strand from the curriculum' using errcode = '22023';
  end if;
  if tg_table_name = 'question_curriculum_links' then
    select count(*) into v_n from public.question_curriculum_links where question_id = new.question_id;
  else
    select count(*) into v_n from public.lesson_curriculum_links where lesson_id = new.lesson_id;
  end if;
  if v_n >= 3 then raise exception 'At most 3 curriculum tags each' using errcode = '22023'; end if;
  return new;
end $$;
revoke execute on function private.trg_curriculum_tag_guard() from public, anon, authenticated;
drop trigger if exists question_curriculum_guard on public.question_curriculum_links;
create trigger question_curriculum_guard before insert on public.question_curriculum_links
  for each row execute function private.trg_curriculum_tag_guard();
drop trigger if exists lesson_curriculum_guard on public.lesson_curriculum_links;
create trigger lesson_curriculum_guard before insert on public.lesson_curriculum_links
  for each row execute function private.trg_curriculum_tag_guard();

-- One sub-strand code → its item, only when exactly one approved sub-strand has it (case and spaces ignored).
create or replace function private.curriculum_code_item(p_code text)
returns uuid language sql stable security definer set search_path = '' as $$
  select case when count(*) = 1 then (array_agg(i.id))[1] end
    from public.curriculum_items i
   where i.kind = 'sub_strand' and i.status = 'approved'
     and lower(regexp_replace(btrim(i.code), '\s+', ' ', 'g')) = lower(regexp_replace(btrim(p_code), '\s+', ' ', 'g'));
$$;
revoke execute on function private.curriculum_code_item(text) from public, anon, authenticated;

-- For the CSV preview: which codes are known (matches = 1), unknown (0) or shared by several curricula (> 1).
create or replace function public.resolve_curriculum_codes(p_codes text[])
returns table (code text, matches integer, item_id uuid, title text)
language sql stable security definer set search_path = '' as $$
  select c, (select count(*)::integer from public.curriculum_items i where i.kind = 'sub_strand' and i.status = 'approved'
               and lower(regexp_replace(btrim(i.code), '\s+', ' ', 'g')) = lower(regexp_replace(btrim(c), '\s+', ' ', 'g'))),
         private.curriculum_code_item(c),
         (select i.title from public.curriculum_items i where i.id = private.curriculum_code_item(c))
    from (select distinct left(x, 80) c from unnest(p_codes[1:600]) x where btrim(x) <> '') s
   where auth.uid() is not null;
$$;
revoke execute on function public.resolve_curriculum_codes(text[]) from public, anon;
grant execute on function public.resolve_curriculum_codes(text[]) to authenticated;

-- Codes for one subject, for the tag picker and the "Download curriculum codes" file.
create or replace function public.curriculum_codes(p_subject uuid)
returns table (strand_id uuid, strand_code text, strand text, sub_strand_id uuid, sub_strand_code text, sub_strand text)
language sql stable security invoker set search_path = '' as $$
  select st.id, st.code, st.title, ss.id, ss.code, ss.title
    from public.curriculum_items st
    join public.curriculum_items ss on ss.parent_id = st.id and ss.kind = 'sub_strand' and ss.status = 'approved'
   where st.parent_id = p_subject and st.kind = 'strand' and st.status = 'approved'
   order by st.position, st.code, ss.position, ss.code;
$$;
revoke execute on function public.curriculum_codes(uuid) from public, anon;
grant execute on function public.curriculum_codes(uuid) to authenticated;

-- Tag many questions or lessons with one sub-strand (the bulk screen and the editors).
create or replace function public.tag_curriculum(p_kind text, p_ids uuid[], p_item uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_id uuid; v_added integer := 0; v_already integer := 0; v_full integer := 0;
begin
  perform private.require_user();
  if not private.feature_enabled('readiness') then raise exception 'Curriculum tags are not switched on yet' using errcode = '42501'; end if;
  if p_kind not in ('question', 'lesson') then raise exception 'Unknown kind' using errcode = '22023'; end if;
  if coalesce(cardinality(p_ids), 0) = 0 or cardinality(p_ids) > 500 then raise exception 'Choose 1 to 500 items' using errcode = '22023'; end if;
  foreach v_id in array p_ids loop
    if p_kind = 'question' then
      if not exists (select 1 from public.questions q where q.id = v_id and private.can_access_bank(q.bank_id)) then
        raise exception 'You can only tag questions in your own question banks' using errcode = '42501';
      end if;
      if exists (select 1 from public.question_curriculum_links where question_id = v_id and item_id = p_item) then v_already := v_already + 1;
      elsif (select count(*) from public.question_curriculum_links where question_id = v_id) >= 3 then v_full := v_full + 1;
      else insert into public.question_curriculum_links (question_id, item_id) values (v_id, p_item); v_added := v_added + 1; end if;
    else
      if not exists (select 1 from public.lessons l where l.id = v_id and private.can_manage_course(l.course_id)) then
        raise exception 'You can only tag lessons in your own courses' using errcode = '42501';
      end if;
      if exists (select 1 from public.lesson_curriculum_links where lesson_id = v_id and item_id = p_item) then v_already := v_already + 1;
      elsif (select count(*) from public.lesson_curriculum_links where lesson_id = v_id) >= 3 then v_full := v_full + 1;
      else insert into public.lesson_curriculum_links (lesson_id, item_id) values (v_id, p_item); v_added := v_added + 1; end if;
    end if;
  end loop;
  return jsonb_build_object('added', v_added, 'already', v_already, 'full', v_full);
end $$;
revoke execute on function public.tag_curriculum(text, uuid[], uuid) from public, anon;
grant execute on function public.tag_curriculum(text, uuid[], uuid) to authenticated;

create or replace function public.untag_curriculum(p_kind text, p_id uuid, p_item uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  perform private.require_user();
  if p_kind = 'question' then
    if not exists (select 1 from public.questions q where q.id = p_id and private.can_access_bank(q.bank_id)) then raise exception 'Not allowed' using errcode = '42501'; end if;
    delete from public.question_curriculum_links where question_id = p_id and item_id = p_item;
  elsif p_kind = 'lesson' then
    if not exists (select 1 from public.lessons l where l.id = p_id and private.can_manage_course(l.course_id)) then raise exception 'Not allowed' using errcode = '42501'; end if;
    delete from public.lesson_curriculum_links where lesson_id = p_id and item_id = p_item;
  else raise exception 'Unknown kind' using errcode = '22023'; end if;
end $$;
revoke execute on function public.untag_curriculum(text, uuid, uuid) from public, anon;
grant execute on function public.untag_curriculum(text, uuid, uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- CSV import (1.6): an optional "curriculum" list of sub-strand codes per row (up to 3).
-- ---------------------------------------------------------------------------
create or replace function public.import_questions(p_bank uuid, p_rows jsonb)
returns integer language plpgsql security definer set search_path = '' as $$
declare
  v_max integer := coalesce(private.limit_value('question_import', 'max_rows'), 200)::integer;
  v_r jsonb; v_no integer := 0; v_row text; v_problem text; v_count integer := 0; v_q uuid; v_code text; v_item uuid;
begin
  perform private.require_user();
  if not (private.feature_enabled('teacher_tools') or private.is_platform_admin()) then
    raise exception 'Question import is not switched on yet' using errcode = '42501';
  end if;
  if not private.feature_on('question_import') then raise exception 'Question import is switched off for now' using errcode = '42501'; end if;
  if not private.can_access_bank(p_bank) then raise exception 'Not allowed' using errcode = '42501'; end if;
  if jsonb_typeof(p_rows) <> 'array' or jsonb_array_length(p_rows) = 0 then raise exception 'The file has no questions' using errcode = '22023'; end if;
  if jsonb_array_length(p_rows) > v_max then
    raise exception 'At most % questions per import (this file has %). Split the file and import it in parts.', v_max, jsonb_array_length(p_rows) using errcode = '22023';
  end if;
  if pg_column_size(p_rows) > 3000000 then raise exception 'The file is too large' using errcode = '22023'; end if;

  -- Check every row first, so nothing is added if any row is wrong.
  for v_r in select * from jsonb_array_elements(p_rows) loop
    v_no := v_no + 1;
    v_row := coalesce(v_r ->> 'row', v_no::text);
    v_problem := private.import_row_problem(v_r);
    if v_problem is not null then raise exception 'Row %: %', v_row, v_problem using errcode = '22023'; end if;
    if jsonb_typeof(v_r -> 'curriculum') = 'array' and jsonb_array_length(v_r -> 'curriculum') > 0 then
      if not private.feature_enabled('readiness') then
        raise exception 'Row %: curriculum tags are not switched on yet. Leave the curriculum column empty.', v_row using errcode = '22023';
      end if;
      if jsonb_array_length(v_r -> 'curriculum') > 3 then raise exception 'Row %: at most 3 curriculum codes', v_row using errcode = '22023'; end if;
      for v_code in select jsonb_array_elements_text(v_r -> 'curriculum') loop
        if private.curriculum_code_item(v_code) is null then
          raise exception 'Row %: curriculum code "%" was not found', v_row, left(v_code, 80) using errcode = '22023';
        end if;
      end loop;
    end if;
  end loop;

  v_no := 0;
  for v_r in select * from jsonb_array_elements(p_rows) loop
    v_no := v_no + 1;
    begin
      v_q := public.save_question(p_bank, null, v_r - 'row' - 'curriculum');
      if jsonb_typeof(v_r -> 'curriculum') = 'array' then
        for v_code in select distinct jsonb_array_elements_text(v_r -> 'curriculum') loop
          v_item := private.curriculum_code_item(v_code);
          insert into public.question_curriculum_links (question_id, item_id) values (v_q, v_item) on conflict do nothing;
        end loop;
      end if;
    exception when others then
      raise exception 'Row %: %', coalesce(v_r ->> 'row', v_no::text), sqlerrm using errcode = '22023';
    end;
    v_count := v_count + 1;
  end loop;
  update public.question_banks set updated_at = now() where id = p_bank;
  return v_count;
end $$;
revoke execute on function public.import_questions(uuid, jsonb) from public, anon;
grant execute on function public.import_questions(uuid, jsonb) to authenticated;

-- ---------------------------------------------------------------------------
-- Revise answers: when the answer was last shown, and the latest answer that counts for readiness.
-- ---------------------------------------------------------------------------
create table if not exists private.readiness_revise (
  user_id uuid not null references auth.users (id) on delete cascade,
  question_id uuid not null references public.questions (id) on delete cascade,
  seen_at timestamptz not null,
  counted_at timestamptz,
  counted_correct boolean,
  primary key (user_id, question_id)
);
alter table private.readiness_revise enable row level security;
revoke all on private.readiness_revise from public, anon, authenticated;

-- The last time this student was shown the question's correct answer: in Revise, or when the quiz or challenge
-- it came from was collected for Revise (within minutes of its answers becoming visible; a slightly late,
-- safe estimate).
create or replace function private.answer_seen_at(p_user uuid, p_question uuid)
returns timestamptz language sql stable security definer set search_path = '' as $$
  select greatest(
    (select r.seen_at from private.readiness_revise r where r.user_id = p_user and r.question_id = p_question),
    (select max(c.collected_at) from private.revision_collected c
      where c.user_id = p_user and c.source = 'assessment'
        and exists (select 1 from public.assessment_questions aq where aq.assessment_id = c.source_id and aq.question_id = p_question)),
    (select max(c.collected_at) from private.revision_collected c
      where c.user_id = p_user and c.source = 'challenge'
        and exists (select 1 from public.daily_challenges d where d.id = c.source_id and p_question = any (d.question_ids))));
$$;
revoke execute on function private.answer_seen_at(uuid, uuid) from public, anon, authenticated;

-- Counts when the Accra calendar date is at least 2 days after the date the answer was last seen.
create or replace function private.revise_answer_counts(p_seen timestamptz, p_now timestamptz default now())
returns boolean language sql immutable set search_path = '' as $$
  select p_seen is null or ((p_now at time zone 'Africa/Accra')::date - (p_seen at time zone 'Africa/Accra')::date) >= 2;
$$;

-- revision_answer (2.4) unchanged for the student, plus the readiness record.
create or replace function public.revision_answer(p_question uuid, p_response jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := private.require_revision(); v_i public.revision_items; q public.questions; v_key jsonb; g record; v_next smallint; v_done boolean := false;
        v_counts boolean;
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
  -- Readiness: this answer counts only if the correct answer was last seen 2 or more days ago. Either way the
  -- correct answer is shown now.
  v_counts := private.revise_answer_counts(private.answer_seen_at(v_uid, p_question));
  insert into private.readiness_revise as r (user_id, question_id, seen_at, counted_at, counted_correct)
  values (v_uid, p_question, now(), case when v_counts then now() end, case when v_counts then coalesce(g.correct, false) end)
  on conflict (user_id, question_id) do update
    set seen_at = now(),
        counted_at = case when v_counts then now() else r.counted_at end,
        counted_correct = case when v_counts then coalesce(g.correct, false) else r.counted_correct end;
  return jsonb_build_object('correct', coalesce(g.correct, false), 'answer', v_key, 'explanation', q.explanation,
    'learned', v_done, 'next_in_days', v_next);
end $$;
revoke execute on function public.revision_answer(uuid, jsonb) from public, anon;
grant execute on function public.revision_answer(uuid, jsonb) to authenticated;

-- ---------------------------------------------------------------------------
-- Readiness
-- ---------------------------------------------------------------------------
-- Latest answer per (student, tagged question) that may count.
create or replace function private.readiness_latest(p_users uuid[])
returns table (user_id uuid, question_id uuid, correct boolean)
language sql stable security definer set search_path = '' as $$
  with tagged as (select distinct k.question_id from public.question_curriculum_links k),
  att as (
    select t.id, t.user_id, t.assessment_id, coalesce(t.submitted_at, t.started_at) as ts
      from public.assessment_attempts t
     where t.user_id = any (p_users) and t.status in ('submitted', 'graded') and not coalesce(t.not_counted, false)
  ),
  ok as (
    select a.id from public.assessments a
     where a.id in (select distinct assessment_id from att)
       and private.assessment_closed_for_all(a.id) and private.results_released(a.id)
  ),
  a as (
    select t.user_id, x.question_id, coalesce(x.is_correct, x.awarded_marks >= q.marks) correct, t.ts
      from att t join ok on ok.id = t.assessment_id
      join public.attempt_answers x on x.attempt_id = t.id
      join tagged g on g.question_id = x.question_id
      join public.questions q on q.id = x.question_id
     where coalesce(x.is_correct, x.awarded_marks >= q.marks) is not null
  ),
  c as (
    select a.user_id, q.id question_id,
           coalesce((select r.correct from private.grade_response(q.type, a.answers -> q.id::text, coalesce(k.answer, '{}'::jsonb), q.marks) r), false) correct,
           a.submitted_at as ts
      from public.daily_challenge_attempts a
      join public.daily_challenges d on d.id = a.challenge_id
      cross join lateral unnest(d.question_ids) u(qid)
      join tagged g on g.question_id = u.qid
      join public.questions q on q.id = u.qid
      left join public.question_answer_keys k on k.question_id = q.id
     where a.user_id = any (p_users) and a.submitted_at is not null and d.closes_at <= now() and not coalesce(a.late, false)
  ),
  r as (
    select r.user_id, r.question_id, r.counted_correct correct, r.counted_at as ts
      from private.readiness_revise r join tagged g on g.question_id = r.question_id
     where r.user_id = any (p_users) and r.counted_at is not null
  )
  select distinct on (u.user_id, u.question_id) u.user_id, u.question_id, u.correct
    from (select * from a union all select * from c union all select * from r) u
   order by u.user_id, u.question_id, u.ts desc;
$$;
revoke execute on function private.readiness_latest(uuid[]) from public, anon, authenticated;

-- The signed-in student's readiness by strand.
create or replace function public.my_readiness()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_uid uuid := auth.uid();
begin
  if v_uid is null then raise exception 'Please sign in' using errcode = '42501'; end if;
  if not private.feature_enabled('readiness') then raise exception 'Readiness is not available yet' using errcode = '42501'; end if;
  return (
    with l as (select * from private.readiness_latest(array[v_uid])),
    t as (
      select l.question_id, l.correct, ss.id ss_id, ss.code ss_code, ss.title ss_title, st.id st_id, st.code st_code, st.title st_title, sj.title subject
        from l join public.question_curriculum_links k on k.question_id = l.question_id
        join public.curriculum_items ss on ss.id = k.item_id
        join public.curriculum_items st on st.id = ss.parent_id
        left join public.curriculum_items sj on sj.id = st.parent_id
    ),
    subs as (select st_id, ss_id, ss_code, ss_title, count(*) answered, count(*) filter (where correct) correct from t group by 1, 2, 3, 4),
    strands as (
      select st_id, st_code, st_title, subject, count(distinct question_id) answered,
             count(distinct question_id) filter (where correct) correct
        from t group by 1, 2, 3, 4
    )
    select jsonb_build_object('min_answers', 5, 'strands', coalesce(jsonb_agg(jsonb_build_object(
        'id', s.st_id, 'code', s.st_code, 'title', s.st_title, 'subject', s.subject, 'answered', s.answered, 'correct', s.correct,
        'sub_strands', (select jsonb_agg(jsonb_build_object('id', b.ss_id, 'code', b.ss_code, 'title', b.ss_title, 'answered', b.answered, 'correct', b.correct)
                                order by b.ss_code) from subs b where b.st_id = s.st_id),
        'due', (select count(*) from public.revision_items i
                 where i.user_id = v_uid and i.due_on <= private.accra_today()
                   and exists (select 1 from public.question_curriculum_links k join public.curriculum_items ss on ss.id = k.item_id
                                where k.question_id = i.question_id and ss.parent_id = s.st_id)),
        'lessons', coalesce((select jsonb_agg(x) from (
            select distinct on (le.id) jsonb_build_object('id', le.id, 'title', le.title, 'course_id', le.course_id) x
              from public.lesson_curriculum_links lk
              join public.curriculum_items ss on ss.id = lk.item_id and ss.parent_id = s.st_id
              join public.lessons le on le.id = lk.lesson_id and le.status = 'published'
             where private.is_enrolled(le.course_id)
             limit 5) y), '[]'::jsonb))
      order by s.correct::numeric / greatest(s.answered, 1), s.st_code), '[]'::jsonb))
    from strands s);
end $$;
revoke execute on function public.my_readiness() from public, anon;
grant execute on function public.my_readiness() to authenticated;

-- The class's 5 weakest strands (at least 5 answers each), for its teachers and admins.
create or replace function public.class_readiness(p_class uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_students uuid[];
begin
  perform private.require_user();
  if not private.feature_enabled('readiness') then raise exception 'Readiness is not available yet' using errcode = '42501'; end if;
  if not private.can_manage_class(p_class) then raise exception 'Only the class teacher can see this' using errcode = '42501'; end if;
  select coalesce(array_agg(e.user_id), '{}') into v_students from public.class_enrolments e where e.class_id = p_class and e.status = 'active';
  return (
    with l as (select * from private.readiness_latest(v_students)),
    t as (
      select l.user_id, l.question_id, l.correct, ss.id ss_id, ss.code ss_code, ss.title ss_title, st.id st_id, st.code st_code, st.title st_title, sj.title subject
        from l join public.question_curriculum_links k on k.question_id = l.question_id
        join public.curriculum_items ss on ss.id = k.item_id
        join public.curriculum_items st on st.id = ss.parent_id
        left join public.curriculum_items sj on sj.id = st.parent_id
    ),
    s1 as (select distinct user_id, question_id, correct, st_id, st_code, st_title, subject from t),
    strands as (
      select st_id, st_code, st_title, subject, count(*) answers, count(*) filter (where correct) correct, count(distinct user_id) students
        from s1 group by 1, 2, 3, 4
    ),
    weak as (select * from strands where answers >= 5 order by correct::numeric / answers, st_code limit 5)
    select jsonb_build_object('students', cardinality(v_students), 'strands_with_answers', (select count(*) from strands),
      'weakest', coalesce((select jsonb_agg(jsonb_build_object(
        'id', w.st_id, 'code', w.st_code, 'title', w.st_title, 'subject', w.subject,
        'answers', w.answers, 'correct', w.correct, 'students', w.students,
        'most_missed', (select jsonb_build_object('code', x.ss_code, 'title', x.ss_title, 'wrong', x.wrong, 'answers', x.n)
                          from (select ss_code, ss_title, count(*) filter (where not correct) wrong, count(*) n from t
                                 where t.st_id = w.st_id group by 1, 2) x
                         where x.wrong > 0 order by x.wrong desc, x.ss_code limit 1),
        -- For "Add to a daily challenge": computer-marked questions from the teacher's banks, not in an open quiz,
        -- the class's hardest first.
        'questions', coalesce((select jsonb_agg(jsonb_build_object('id', z.id, 'prompt', z.prompt, 'pct', z.pct) order by z.pct nulls last, z.id) from (
            select distinct on (q.id) q.id, left(q.prompt, 200) prompt,
                   (select round(100.0 * count(*) filter (where s1.correct) / nullif(count(*), 0)) from s1 where s1.question_id = q.id) pct
              from public.question_curriculum_links k
              join public.curriculum_items ss on ss.id = k.item_id and ss.parent_id = w.st_id
              join public.questions q on q.id = k.question_id
             where private.auto_marked(q.type) and private.can_access_bank(q.bank_id) and not private.question_in_use(q.id)
             limit 40) z), '[]'::jsonb))
        order by w.correct::numeric / w.answers, w.st_code) from weak w), '[]'::jsonb)));
end $$;
revoke execute on function public.class_readiness(uuid) from public, anon;
grant execute on function public.class_readiness(uuid) to authenticated;

-- Revise filtered to one strand ("Revise this"): the same due questions, only those tagged in that strand.
create or replace function private.revision_due_ids_strand(p_user uuid, p_strand uuid)
returns setof uuid language sql stable security definer set search_path = '' as $$
  select i.question_id from public.revision_items i
   where i.user_id = p_user and i.due_on <= private.accra_today() and not private.question_in_use(i.question_id)
     and exists (select 1 from public.question_curriculum_links k join public.curriculum_items ss on ss.id = k.item_id
                  where k.question_id = i.question_id and ss.parent_id = p_strand)
   order by i.due_on, i.interval_days, i.created_at
   limit coalesce(private.limit_value('revision', 'daily'), 10)::integer;
$$;
revoke execute on function private.revision_due_ids_strand(uuid, uuid) from public, anon, authenticated;

drop function if exists public.revision_today();
create or replace function public.revision_today(p_strand uuid default null)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_uid uuid := private.require_revision();
        v_ids uuid[] := case when p_strand is null then array(select private.revision_due_ids(v_uid))
                             else array(select private.revision_due_ids_strand(v_uid, p_strand)) end;
begin
  return jsonb_build_object('total', (select count(*) from public.revision_items where user_id = v_uid),
    'strand', case when p_strand is not null then (select jsonb_build_object('id', i.id, 'code', i.code, 'title', i.title)
                                                    from public.curriculum_items i where i.id = p_strand and i.kind = 'strand') end,
    'questions', coalesce((select jsonb_agg(jsonb_build_object('id', q.id, 'type', q.type, 'prompt', q.prompt, 'data', q.data,
        'step', i.interval_days, 'source', i.source,
        'options', coalesce((select jsonb_agg(jsonb_build_object('id', o.id, 'label', o.label) order by o.position) from public.question_options o where o.question_id = q.id), '[]'::jsonb))
      order by d.ord)
      from unnest(v_ids) with ordinality d(qid, ord)
      join public.questions q on q.id = d.qid
      join public.revision_items i on i.user_id = v_uid and i.question_id = q.id), '[]'::jsonb));
end $$;
revoke execute on function public.revision_today(uuid) from public, anon;
grant execute on function public.revision_today(uuid) to authenticated;
