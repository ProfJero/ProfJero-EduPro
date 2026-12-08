-- Course bin, part 3: a class page no longer lists a course that is in the bin (for its teachers too).

create or replace function public.class_learning(p_class uuid)
returns table (course_id uuid, title text, short_description text, cover_url text, visibility text, status text, lessons bigint, my_progress numeric)
language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.require_user();
  if not (private.is_class_member(p_class) or private.can_manage_class(p_class)) then raise exception 'Join this class to see its lessons' using errcode = '42501'; end if;
  return query
    select c.id, c.title, c.short_description, c.cover_url, c.visibility::text, c.status::text,
      (select count(*) from public.lessons l where l.course_id = c.id and l.status = 'published'),
      (select e.progress_pct from public.course_enrolments e where e.course_id = c.id and e.user_id = (select auth.uid()))
    from public.class_courses cc join public.courses c on c.id = cc.course_id
    where cc.class_id = p_class and c.deleted_at is null and (c.status = 'published' or private.can_manage_class(p_class))
    order by cc.created_at;
end $$;
revoke execute on function public.class_learning(uuid) from public, anon;
grant execute on function public.class_learning(uuid) to authenticated;
