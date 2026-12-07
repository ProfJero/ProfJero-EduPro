-- Phase 0.4 · Fewer requests per page load.
--  * save_answers: one call saves a batch of answers (was one call per answer).
--  * my_context: also returns the profile, public settings, unread count, my courses and
--    my classes, so the app boots with one request instead of six.

create or replace function public.save_answers(p_attempt uuid, p_answers jsonb)
returns timestamptz language plpgsql security definer set search_path = '' as $$
declare r record; n integer := 0;
begin
  perform private.require_user();
  if jsonb_typeof(p_answers) <> 'object' then raise exception 'Invalid answers' using errcode = '22023'; end if;
  if (select count(*) from jsonb_object_keys(p_answers)) > 200 then raise exception 'Too many answers in one batch' using errcode = '22023'; end if;
  for r in select key, value from jsonb_each(p_answers) loop
    if r.key !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then raise exception 'Invalid question' using errcode = '22023'; end if;
    perform public.save_answer(p_attempt, r.key::uuid, r.value); -- same checks: owner, in progress, server deadline
    n := n + 1;
  end loop;
  return now();
end $$;
revoke execute on function public.save_answers(uuid, jsonb) from public, anon;
grant execute on function public.save_answers(uuid, jsonb) to authenticated;

create or replace function public.my_context()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_uid uuid := private.require_user();
begin
  return jsonb_build_object(
    'user_id', v_uid,
    'roles', coalesce((select jsonb_agg(r.role order by r.role) from public.user_roles r where r.user_id = v_uid), '[]'::jsonb),
    'schools', coalesce((
      select jsonb_agg(jsonb_build_object(
        'school_id', s.id, 'name', s.name, 'slug', s.slug, 'status', s.status, 'logo_url', s.logo_url,
        'roles', (select jsonb_agg(m2.role) from public.school_memberships m2
                  where m2.school_id = s.id and m2.user_id = v_uid and m2.status = 'active')
      ) order by s.name)
      from public.schools s
      where s.id in (select m.school_id from public.school_memberships m where m.user_id = v_uid and m.status = 'active')
    ), '[]'::jsonb),
    'school_applications', coalesce((
      select jsonb_agg(jsonb_build_object('school_id', s.id, 'name', s.name, 'status', s.status, 'created_at', s.created_at))
      from public.schools s where s.applied_by = v_uid and s.status in ('pending', 'rejected')
    ), '[]'::jsonb),
    'teaches_classes', exists (select 1 from public.class_teachers ct where ct.user_id = v_uid),
    'pending_invitations', (
      select count(*) from public.school_invitations i
      where i.email = (select (auth.jwt() ->> 'email'))::extensions.citext and i.status = 'pending' and i.expires_at > now()
    ),
    'entitlements', coalesce((
      select jsonb_object_agg(e.feature_key, jsonb_build_object('enabled', e.enabled, 'limit', e.limit_value, 'plans', e.source_plans))
      from private.entitlements_for(v_uid) e
    ), '{}'::jsonb),
    'is_edupro', exists (
      select 1 from private.entitlements_for(v_uid) e where e.enabled and exists (
        select 1 from unnest(e.source_plans) c join public.plans p on p.code = c where p.tier = 'edupro')),
    -- Boot bundle (Phase 0.4): seeded straight into the app's query cache.
    'profile', (select to_jsonb(p) from public.profiles p where p.id = v_uid),
    'settings', coalesce((select jsonb_object_agg(s.key, s.value) from public.platform_settings s where s.is_public), '{}'::jsonb),
    'unread', (select count(*) from public.notifications n where n.user_id = v_uid and n.read_at is null),
    'courses', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', e.id, 'course_id', e.course_id, 'status', e.status, 'progress_pct', e.progress_pct, 'source', e.source, 'last_lesson_id', e.last_lesson_id,
        'last_activity_at', e.last_activity_at, 'enrolled_at', e.enrolled_at, 'completed_at', e.completed_at,
        'course', case when c.id is null then null else jsonb_build_object('id', c.id, 'slug', c.slug, 'title', c.title, 'short_description', c.short_description,
          'cover_url', c.cover_url, 'level', c.level, 'estimated_hours', c.estimated_hours, 'is_premium', c.is_premium, 'subject', c.subject,
          'category', case when cat.id is null then null else jsonb_build_object('name', cat.name, 'slug', cat.slug, 'icon', cat.icon) end) end
      ) order by e.last_activity_at desc nulls last)
      from public.course_enrolments e
      left join public.courses c on c.id = e.course_id
      left join public.categories cat on cat.id = c.category_id
      where e.user_id = v_uid
    ), '[]'::jsonb),
    'classes', coalesce((
      select jsonb_agg(jsonb_build_object('class_id', e.class_id, 'cls', jsonb_build_object('id', k.id, 'name', k.name, 'stream', k.stream, 'level', k.level, 'color', k.color,
        'school', case when s.id is null then null else jsonb_build_object('name', s.name) end)))
      from public.class_enrolments e join public.school_classes k on k.id = e.class_id left join public.schools s on s.id = k.school_id
      where e.user_id = v_uid and e.status = 'active'
    ), '[]'::jsonb)
  );
end $$;

-- One call for the learner's work (was 6–7 calls on Home and Assessments).
-- SECURITY INVOKER: row-level security decides exactly what the learner sees, as before.
create or replace function public.learner_work()
returns jsonb language sql stable security invoker set search_path = '' as $$
  with me as (select (select auth.uid()) as uid),
  subs as (
    select s.*, to_jsonb(g) as grade
    from public.assignment_submissions s
    left join lateral (select g.submission_id, g.score, g.feedback, g.rubric_scores, g.graded_at from public.submission_grades g where g.submission_id = s.id limit 1) g on true
    where s.user_id = (select uid from me)
  ),
  res as (select r.* from public.assessment_results r where r.user_id = (select uid from me)),
  att as (select t.id, t.assessment_id, t.status, t.attempt_no, t.started_at, t.submitted_at, t.deadline_at from public.assessment_attempts t where t.user_id = (select uid from me))
  select jsonb_build_object(
    'assignments', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', a.id, 'title', a.title, 'instructions', a.instructions, 'due_at', a.due_at, 'allow_late', a.allow_late, 'max_marks', a.max_marks,
        'submission_types', a.submission_types, 'attachments', a.attachments, 'status', a.status, 'course_id', a.course_id, 'class_id', a.class_id,
        'created_by', a.created_by, 'created_at', a.created_at,
        'course', (select jsonb_build_object('title', c.title) from public.courses c where c.id = a.course_id),
        'cls', (select jsonb_build_object('name', k.name) from public.school_classes k where k.id = a.class_id),
        'submission', (select jsonb_build_object('id', s.id, 'assignment_id', s.assignment_id, 'status', s.status, 'text_response', s.text_response, 'link_url', s.link_url,
          'submitted_at', s.submitted_at, 'is_late', s.is_late, 'revision', s.revision, 'updated_at', s.updated_at) from subs s where s.assignment_id = a.id limit 1),
        'grade', (select case when s.grade ? 'score' then s.grade end from subs s where s.assignment_id = a.id limit 1)
      ) order by a.due_at asc nulls last)
      from public.assignments a where a.status = 'published' and a.created_by <> (select uid from me)), '[]'::jsonb),
    'assessments', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', x.id, 'title', x.title, 'instructions', x.instructions, 'kind', x.kind, 'course_id', x.course_id, 'class_id', x.class_id, 'opens_at', x.opens_at,
        'closes_at', x.closes_at, 'duration_minutes', x.duration_minutes, 'pass_mark_pct', x.pass_mark_pct, 'max_attempts', x.max_attempts,
        'results_visibility', x.results_visibility, 'status', x.status, 'created_by', x.created_by,
        'course', (select jsonb_build_object('title', c.title) from public.courses c where c.id = x.course_id),
        'cls', (select jsonb_build_object('name', k.name) from public.school_classes k where k.id = x.class_id),
        'attempts', coalesce((select jsonb_agg(to_jsonb(t) order by t.started_at desc) from att t where t.assessment_id = x.id), '[]'::jsonb),
        'open', (select to_jsonb(t) from att t where t.assessment_id = x.id and t.status = 'in_progress' limit 1),
        'best', (select jsonb_build_object('attempt_id', r.attempt_id, 'assessment_id', r.assessment_id, 'score', r.score, 'max_score', r.max_score,
          'percentage', r.percentage, 'passed', r.passed, 'pending_manual', r.pending_manual) from res r where r.assessment_id = x.id order by r.percentage desc nulls last limit 1)
      ) order by x.closes_at asc nulls last)
      from public.assessments x where x.status = 'published' and x.created_by <> (select uid from me)), '[]'::jsonb),
    'activity', coalesce((select jsonb_agg(jsonb_build_object('created_at', l.created_at, 'kind', l.kind))
      from public.learning_activity l where l.user_id = (select uid from me) and l.created_at >= now() - interval '14 days'), '[]'::jsonb)
  );
$$;
revoke execute on function public.learner_work() from public, anon;
grant execute on function public.learner_work() to authenticated;
