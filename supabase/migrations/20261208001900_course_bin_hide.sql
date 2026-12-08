-- Course bin, part 2: a course in the bin also disappears from places that read it with elevated rights.
-- * is_enrolled() is false for a course in the bin, so its lessons, quizzes and assignments close for learners.
-- * my_context() (the start-up bundle) leaves courses in the bin out of the learner's course list.
-- No change while the bin is empty.

create or replace function private.is_enrolled(p_course uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.course_enrolments e
    where e.course_id = p_course and e.user_id = (select auth.uid()) and e.status in ('active', 'completed')
  ) and not private.course_in_bin(p_course);
$$;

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
      where e.user_id = v_uid and c.deleted_at is null
    ), '[]'::jsonb),
    'classes', coalesce((
      select jsonb_agg(jsonb_build_object('class_id', e.class_id, 'cls', jsonb_build_object('id', k.id, 'name', k.name, 'stream', k.stream, 'level', k.level, 'color', k.color,
        'school', case when s.id is null then null else jsonb_build_object('name', s.name) end)))
      from public.class_enrolments e join public.school_classes k on k.id = e.class_id left join public.schools s on s.id = k.school_id
      where e.user_id = v_uid and e.status = 'active'
    ), '[]'::jsonb)
  );
end $$;

