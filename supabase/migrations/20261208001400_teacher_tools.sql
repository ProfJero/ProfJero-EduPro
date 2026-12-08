-- Phase 1.6 · Teacher tools, behind features.teacher_tools (off by default).
-- * import_questions(bank, rows): add many questions to a bank in one request. The page reads the CSV
--   on the device (nothing is uploaded or stored) and sends rows in the same shape as save_question.
--   Every row is checked again here; one bad row adds nothing (all or nothing), and the error names
--   the spreadsheet row. At most limits.question_import.max_rows rows (default 200) per import.
-- * duplicate_assessment(assessment, course | class, title): copy an assessment's settings and its
--   question list to a course or class the caller can manage, including the same class (resits).
--   The copy is a draft with no dates; attempts, results, grants, penalties and lesson links are not copied.

insert into public.platform_settings (key, value, is_public, description)
values ('features.teacher_tools', 'false'::jsonb, true, 'Phase 1.6 · Teacher tools: import questions from a CSV file and duplicate an assessment to classes')
on conflict (key) do nothing;

-- The import size limit joins the editable limits (Usage limits & switches).
create or replace function private.limit_defaults()
returns jsonb language sql immutable set search_path = '' as $$
  select '{
    "ai":           {"enabled": true,  "per_user_day": 20, "teacher_per_day": 40, "platform_day": 1500, "max_message_chars": 4000, "max_output_tokens": 8000},
    "uploads":      {"enabled": true,  "per_user_day": 20, "avatar_mb": 2, "course_media_mb": 50, "submission_mb": 10},
    "code_runner":  {"enabled": true,  "per_user_day": 60},
    "push":         {"enabled": true,  "per_user_day": 40},
    "email":        {"enabled": false, "platform_day": 250},
    "messages":     {"enabled": true,  "per_user_day": 300, "max_chars": 4000},
    "discussions":  {"enabled": true,  "per_user_day": 5},
    "presence":     {"enabled": true},
    "error_reports":{"enabled": true,  "per_device_hour": 5, "keep_days": 14},
    "question_import": {"enabled": true, "max_rows": 200}
  }'::jsonb;
$$;
insert into public.platform_settings (key, value, is_public, description)
values ('limits.question_import', '{}'::jsonb, true, 'Usage limits & switch (empty = defaults)')
on conflict (key) do nothing;

-- ---------------------------------------------------------------------------
-- One row, checked before anything is written. Returns a plain-English problem, or null.
create or replace function private.import_row_problem(r jsonb)
returns text language plpgsql immutable set search_path = '' as $$
declare
  v_type text := r ->> 'type';
  v_opts jsonb := coalesce(r -> 'options', '[]'::jsonb);
  v_key jsonb := coalesce(r -> 'key', '{}'::jsonb);
  v_n integer; v_i jsonb; v_marks numeric;
begin
  if jsonb_typeof(r) <> 'object' then return 'not a question'; end if;
  if v_type is null or v_type not in ('multiple_choice', 'multiple_select', 'true_false', 'fill_blank', 'short_answer', 'essay', 'matching', 'ordering') then
    return 'unknown question type';
  end if;
  if coalesce(btrim(r ->> 'prompt'), '') = '' then return 'the question is empty'; end if;
  if char_length(r ->> 'prompt') > 5000 then return 'the question is longer than 5,000 characters'; end if;
  if char_length(coalesce(r ->> 'explanation', '')) > 5000 then return 'the explanation is longer than 5,000 characters'; end if;
  if char_length(coalesce(r ->> 'category', '')) > 100 then return 'the category is longer than 100 characters'; end if;
  if coalesce(r ->> 'difficulty', 'medium') not in ('easy', 'medium', 'hard') then return 'difficulty must be easy, medium or hard'; end if;
  begin v_marks := coalesce((r ->> 'marks')::numeric, 1); exception when others then return 'marks must be a number'; end;
  if v_marks <= 0 or v_marks > 1000 then return 'marks must be more than 0 and at most 1,000'; end if;
  if jsonb_typeof(coalesce(r -> 'tags', '[]'::jsonb)) <> 'array' or jsonb_array_length(coalesce(r -> 'tags', '[]'::jsonb)) > 20 then return 'at most 20 tags'; end if;

  if v_type in ('multiple_choice', 'multiple_select', 'true_false') then
    if jsonb_typeof(v_opts) <> 'array' then return 'options are missing'; end if;
    v_n := jsonb_array_length(v_opts);
    if v_n < 2 then return 'add at least two options'; end if;
    if v_n > 8 then return 'at most 8 options'; end if;
    for v_i in select * from jsonb_array_elements(v_opts) loop
      if coalesce(btrim(v_i ->> 'label'), '') = '' then return 'an option is empty'; end if;
      if char_length(v_i ->> 'label') > 1000 then return 'an option is longer than 1,000 characters'; end if;
    end loop;
    if jsonb_typeof(v_key -> 'correct_index') <> 'array' or jsonb_array_length(v_key -> 'correct_index') = 0 then return 'no correct answer'; end if;
    if exists (select 1 from jsonb_array_elements_text(v_key -> 'correct_index') x where x !~ '^\d+$' or x::int >= v_n) then return 'the correct answer is not one of the options'; end if;
    if v_type <> 'multiple_select' and jsonb_array_length(v_key -> 'correct_index') > 1 then return 'only one option can be correct'; end if;
  elsif v_type in ('fill_blank', 'short_answer') then
    if jsonb_typeof(coalesce(v_key -> 'accepted', '[]'::jsonb)) <> 'array' then return 'accepted answers are not a list'; end if;
    if v_type = 'fill_blank' and jsonb_array_length(coalesce(v_key -> 'accepted', '[]'::jsonb)) = 0 then return 'add at least one accepted answer'; end if;
    if jsonb_array_length(coalesce(v_key -> 'accepted', '[]'::jsonb)) > 20 then return 'at most 20 accepted answers'; end if;
  elsif v_type = 'matching' then
    v_n := jsonb_array_length(coalesce(r #> '{data,left}', '[]'::jsonb));
    if v_n < 2 then return 'add at least two pairs'; end if;
    if v_n > 12 or v_n <> jsonb_array_length(coalesce(r #> '{data,right}', '[]'::jsonb)) then return 'pairs do not line up'; end if;
    if exists (select 1 from jsonb_array_elements(r #> '{data,left}') l where coalesce(btrim(l ->> 'text'), '') = '' or not (v_key -> 'pairs') ? (l ->> 'id')) then return 'a pair is incomplete'; end if;
    if exists (select 1 from jsonb_array_elements(r #> '{data,right}') x where coalesce(btrim(x ->> 'text'), '') = '') then return 'a pair is incomplete'; end if;
  elsif v_type = 'ordering' then
    v_n := jsonb_array_length(coalesce(r #> '{data,items}', '[]'::jsonb));
    if v_n < 2 then return 'add at least two items'; end if;
    if v_n > 12 then return 'at most 12 items'; end if;
    if exists (select 1 from jsonb_array_elements(r #> '{data,items}') x where coalesce(btrim(x ->> 'text'), '') = '') then return 'an item is empty'; end if;
    if jsonb_array_length(coalesce(v_key -> 'order', '[]'::jsonb)) <> v_n then return 'the order does not match the items'; end if;
  end if;
  return null;
end $$;

create or replace function public.import_questions(p_bank uuid, p_rows jsonb)
returns integer language plpgsql security definer set search_path = '' as $$
declare
  v_max integer := coalesce(private.limit_value('question_import', 'max_rows'), 200)::integer;
  v_r jsonb; v_no integer := 0; v_row text; v_problem text; v_count integer := 0;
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
  end loop;

  v_no := 0;
  for v_r in select * from jsonb_array_elements(p_rows) loop
    v_no := v_no + 1;
    begin
      perform public.save_question(p_bank, null, v_r - 'row');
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
revoke execute on function private.import_row_problem(jsonb) from public, anon;

-- ---------------------------------------------------------------------------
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
  -- The same rule as creating an assessment there.
  if not ((p_course is not null and private.can_manage_course(p_course)) or (p_class is not null and private.can_manage_class(p_class))) then
    raise exception 'You cannot add assessments to that course or class' using errcode = '42501';
  end if;
  select * into v_a from public.assessments where id = p_assessment;
  if v_title is null then v_title := left(v_a.title, 153) || ' (copy)'; end if;
  if char_length(v_title) < 2 then raise exception 'The title is too short' using errcode = '22023'; end if;

  insert into public.assessments (title, instructions, kind, course_id, class_id, opens_at, closes_at, duration_minutes, pass_mark_pct,
    max_attempts, shuffle_questions, shuffle_options, results_visibility, show_correct_answers, results_released, status, created_by, weight, integrity)
  values (v_title, v_a.instructions, v_a.kind, p_course, p_class, null, null, v_a.duration_minutes, v_a.pass_mark_pct,
    v_a.max_attempts, v_a.shuffle_questions, v_a.shuffle_options, v_a.results_visibility, v_a.show_correct_answers, false, 'draft', v_uid, v_a.weight, v_a.integrity)
  returning id into v_new;

  insert into public.assessment_questions (assessment_id, question_id, position, marks_override)
  select v_new, q.question_id, q.position, q.marks_override from public.assessment_questions q where q.assessment_id = p_assessment;
  return v_new;
end $$;
revoke execute on function public.duplicate_assessment(uuid, uuid, uuid, text) from public, anon;
grant execute on function public.duplicate_assessment(uuid, uuid, uuid, text) to authenticated;
