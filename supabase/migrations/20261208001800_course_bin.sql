-- Course deletion with a 30-day bin, behind features.course_delete (off by default).
-- * Only platform admins delete. delete_course(course, typed title) moves the course to the bin:
--   it is archived and hidden from everyone but platform admins at once.
-- * restore_course() puts it back as it was; purge_course() deletes it for good straight away.
-- * The nightly cleanup (pje-usage-cleanup) removes courses that have been in the bin for 30 days.
-- * Issued certificates survive the deletion: they keep the course title and the learner's name.

insert into public.platform_settings (key, value, is_public, description)
values ('features.course_delete', 'false'::jsonb, true, 'Course deletion: platform admins can delete any course; it stays in a bin for 30 days before it is removed for good')
on conflict (key) do nothing;

alter table public.courses
  add column if not exists deleted_at timestamptz,
  add column if not exists deleted_by uuid references auth.users (id) on delete set null,
  add column if not exists status_before_delete public.content_status;
create index if not exists courses_deleted_idx on public.courses (deleted_at) where deleted_at is not null;

-- Certificates outlive their course.
alter table public.certificates alter column course_id drop not null;
alter table public.certificates drop constraint if exists certificates_course_id_fkey;
alter table public.certificates
  add constraint certificates_course_id_fkey foreign key (course_id) references public.courses (id) on delete set null;

create or replace function public.verify_certificate(p_serial text)
returns jsonb language sql stable security definer set search_path = '' as $$
  select case when exists (select 1 from public.platform_settings s where s.key = 'certificates.public_verification' and s.value = 'false'::jsonb)
              and not (select private.is_platform_admin()) then jsonb_build_object('hidden', true)
         else (select jsonb_build_object('serial', c.serial, 'learner_name', c.learner_name, 'course_title', c.course_title,
                 'issuer_name', c.issuer_name, 'completed_on', c.completed_on, 'issued_at', c.issued_at, 'status', c.status,
                 'course_slug', case when co.deleted_at is null then co.slug end)
               from public.certificates c left join public.courses co on co.id = c.course_id where c.serial = upper(btrim(p_serial))) end;
$$;

-- A course in the bin is visible and manageable only by platform admins.
create or replace function private.course_in_bin(p_course uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.courses c where c.id = p_course and c.deleted_at is not null);
$$;

create or replace function private.can_manage_course(p_course uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select private.is_platform_admin()
      or (not private.course_in_bin(p_course) and (
            private.is_course_instructor(p_course)
         or exists (select 1 from public.courses c where c.id = p_course and c.school_id is not null and private.is_school_admin(c.school_id))));
$$;

create or replace function private.can_view_course(p_course uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select private.is_platform_admin() or exists (
    select 1 from public.courses c
    where c.id = p_course and c.deleted_at is null and (
      (c.status = 'published' and c.visibility in ('public', 'unlisted'))
      or (c.status = 'published' and c.visibility = 'school' and private.is_school_member(c.school_id))
      or (c.status in ('published', 'unpublished') and private.is_enrolled(c.id))
      or private.can_manage_course(c.id)
      or private.teaches_course_class(c.id)
    )
  );
$$;

drop policy if exists courses_read on public.courses;
create policy courses_read on public.courses for select to anon, authenticated
  using ((deleted_at is null and (owner_id = (select auth.uid()) or (status = 'published' and visibility in ('public', 'unlisted'))))
         or private.can_view_course(id));

drop policy if exists courses_delete on public.courses;
create policy courses_delete on public.courses for delete to authenticated
  using ((owner_id = (select auth.uid()) and status = 'draft' and deleted_at is null) or (select private.is_platform_admin()));

-- What would be lost: shown in the confirm box.
create or replace function public.course_delete_impact(p_course uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_title text;
begin
  if not private.is_platform_admin() then raise exception 'Only an admin can delete a course' using errcode = '42501'; end if;
  select c.title into v_title from public.courses c where c.id = p_course;
  if v_title is null then raise exception 'Course not found' using errcode = 'P0002'; end if;
  return jsonb_build_object(
    'title', v_title,
    'students', (select count(*) from public.course_enrolments e where e.course_id = p_course),
    'lessons', (select count(*) from public.lessons l where l.course_id = p_course),
    'assessments', (select count(*) from public.assessments a where a.course_id = p_course),
    'attempts', (select count(*) from public.assessment_attempts t join public.assessments a on a.id = t.assessment_id where a.course_id = p_course),
    'certificates', (select count(*) from public.certificates x where x.course_id = p_course),
    'classes', (select count(*) from public.class_courses k where k.course_id = p_course));
end $$;

create or replace function public.delete_course(p_course uuid, p_confirm_title text)
returns timestamptz language plpgsql security definer set search_path = '' as $$
declare v_c public.courses;
begin
  if not private.feature_enabled('course_delete') then raise exception 'Deleting courses is not switched on' using errcode = '42501'; end if;
  if not private.is_platform_admin() then raise exception 'Only an admin can delete a course' using errcode = '42501'; end if;
  select * into v_c from public.courses c where c.id = p_course for update;
  if v_c.id is null then raise exception 'Course not found' using errcode = 'P0002'; end if;
  if v_c.deleted_at is not null then raise exception 'This course is already in the bin' using errcode = '22023'; end if;
  if lower(btrim(coalesce(p_confirm_title, ''))) <> lower(btrim(v_c.title)) then
    raise exception 'Type the course name exactly to confirm' using errcode = '22023';
  end if;
  update public.courses set deleted_at = now(), deleted_by = auth.uid(), status_before_delete = status, status = 'archived'
   where id = p_course;
  perform private.audit('course.delete', 'course', p_course::text, jsonb_build_object('title', v_c.title, 'status', v_c.status));
  return now() + interval '30 days';
end $$;

create or replace function public.restore_course(p_course uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare v_c public.courses;
begin
  if not private.is_platform_admin() then raise exception 'Only an admin can restore a course' using errcode = '42501'; end if;
  select * into v_c from public.courses c where c.id = p_course for update;
  if v_c.id is null or v_c.deleted_at is null then raise exception 'This course is not in the bin' using errcode = 'P0002'; end if;
  update public.courses set status = coalesce(status_before_delete, 'draft'), deleted_at = null, deleted_by = null, status_before_delete = null
   where id = p_course;
  perform private.audit('course.restore', 'course', p_course::text, jsonb_build_object('title', v_c.title));
end $$;

create or replace function public.purge_course(p_course uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare v_c public.courses;
begin
  if not private.is_platform_admin() then raise exception 'Only an admin can delete a course' using errcode = '42501'; end if;
  select * into v_c from public.courses c where c.id = p_course for update;
  if v_c.id is null or v_c.deleted_at is null then raise exception 'Move the course to the bin first' using errcode = 'P0002'; end if;
  delete from public.courses where id = p_course;
  perform private.audit('course.purge', 'course', p_course::text, jsonb_build_object('title', v_c.title));
end $$;

create or replace function public.deleted_courses()
returns table (id uuid, title text, school text, prior_status public.content_status, deleted_at timestamptz, deleted_by_name text, purge_on timestamptz)
language plpgsql stable security definer set search_path = '' as $$
begin
  if not private.is_platform_admin() then raise exception 'Only an admin can see deleted courses' using errcode = '42501'; end if;
  return query
    select c.id, c.title, s.name, c.status_before_delete, c.deleted_at, p.full_name, c.deleted_at + interval '30 days'
      from public.courses c left join public.schools s on s.id = c.school_id left join public.profiles p on p.id = c.deleted_by
     where c.deleted_at is not null order by c.deleted_at desc limit 200;
end $$;

-- Nightly: remove courses that have been in the bin for 30 days (runs even if the switch is later turned off).
create or replace function private.purge_course_bin()
returns integer language sql security definer set search_path = '' as $$
  with d as (delete from public.courses where deleted_at < now() - interval '30 days' returning 1) select count(*)::integer from d;
$$;
do $$ begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.unschedule(jobid) from cron.job where jobname = 'pje-usage-cleanup';
    perform cron.schedule('pje-usage-cleanup', '17 2 * * *', 'select private.cleanup_usage_counters(); select private.purge_course_bin()');
  end if;
exception when others then raise notice 'cleanup not scheduled: %', sqlerrm;
end $$;

revoke execute on function private.purge_course_bin(), private.course_in_bin(uuid) from public, anon, authenticated;
grant execute on function private.course_in_bin(uuid) to authenticated;
revoke execute on function public.course_delete_impact(uuid), public.delete_course(uuid, text), public.restore_course(uuid),
  public.purge_course(uuid), public.deleted_courses() from public, anon;
grant execute on function public.course_delete_impact(uuid), public.delete_course(uuid, text), public.restore_course(uuid),
  public.purge_course(uuid), public.deleted_courses() to authenticated;
