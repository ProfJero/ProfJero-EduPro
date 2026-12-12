-- Background saves that were never sent (a Supabase request is only sent once awaited), fixed without extra requests.
--  * Last opened lesson: complete_lesson now saves "Resume" (the next lesson) in the same write. Opening a lesson
--    without completing it is not saved (that would be one more request per lesson).
--  * Last active: my_context (the start-up request) stamps profiles.last_seen_at at most once per day (Ghana time).
--    Teachers see it on the class student list.
-- Stored settings and switches are not touched.

create or replace function public.complete_lesson(p_lesson uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := private.require_user();
  v_l public.lessons;
  v_pct numeric;
  v_status public.enrolment_status;
begin
  select * into v_l from public.lessons where id = p_lesson;
  if not found or v_l.status <> 'published' then raise exception 'Lesson not found' using errcode = 'P0002'; end if;
  if not private.is_enrolled(v_l.course_id) then raise exception 'Enrol in this course to track progress' using errcode = '42501'; end if;

  if v_l.completion_rule = 'quiz_pass' and v_l.quiz_assessment_id is not null then
    if not exists (select 1 from public.assessment_results r where r.assessment_id = v_l.quiz_assessment_id and r.user_id = v_uid and r.passed) then
      raise exception 'Pass the lesson quiz to complete this lesson' using errcode = 'P0001';
    end if;
  elsif v_l.completion_rule = 'assignment_submit' and v_l.assignment_id is not null then
    if not exists (select 1 from public.assignment_submissions s where s.assignment_id = v_l.assignment_id and s.user_id = v_uid and s.status in ('submitted', 'graded')) then
      raise exception 'Submit the lesson assignment to complete this lesson' using errcode = 'P0001';
    end if;
  end if;

  insert into public.lesson_progress (user_id, lesson_id, course_id, status, completed_at)
  values (v_uid, p_lesson, v_l.course_id, 'completed', now())
  on conflict (user_id, lesson_id) do update set status = 'completed', completed_at = coalesce(public.lesson_progress.completed_at, now()), last_opened_at = now();
  insert into public.learning_activity (user_id, kind, course_id, lesson_id) values (v_uid, 'lesson_completed', v_l.course_id, p_lesson);

  -- "Resume" goes to the next lesson (or this one if it was the last), saved with this write: no extra request.
  update public.course_enrolments set last_activity_at = now(), last_lesson_id = coalesce((
      select l.id from public.lessons l join public.course_modules m on m.id = l.module_id
       where l.course_id = v_l.course_id and l.status = 'published' and m.status = 'published'
         and (m.position, l.position, l.id::text) > ((select m2.position from public.course_modules m2 where m2.id = v_l.module_id), v_l.position, v_l.id::text)
       order by m.position, l.position, l.id::text limit 1), p_lesson)
   where course_id = v_l.course_id and user_id = v_uid;
  v_pct := private.recompute_course_progress(v_uid, v_l.course_id);
  select status into v_status from public.course_enrolments where course_id = v_l.course_id and user_id = v_uid;
  return jsonb_build_object('progress_pct', v_pct, 'course_status', v_status);
end $$;

-- my_context keeps its body as private.my_context_base(); the public wrapper adds the once-a-day stamp.
-- (A later migration that replaces public.my_context must keep calling private.my_context_base() or the stamp.)
alter function public.my_context() rename to my_context_base;
alter function public.my_context_base() set schema private;
revoke execute on function private.my_context_base() from public, anon, authenticated;

create function public.my_context()
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
begin
  update public.profiles set last_seen_at = now()
   where id = auth.uid() and (last_seen_at is null or (last_seen_at at time zone 'Africa/Accra')::date < private.accra_today());
  return private.my_context_base();
end $$;
revoke execute on function public.my_context() from public, anon;
grant execute on function public.my_context() to authenticated;
