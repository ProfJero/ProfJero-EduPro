-- 1.9c Paging for school lists.
-- school_people takes an optional page (p_limit, p_offset) and search (p_search) and returns the total for
-- the search with every row, so the Students and Teachers pages load one page in one request.
-- Without p_limit it returns everyone as before (CSV export, the class page's "Add student" list).
-- Search covers the name and student number; the email too, but only for school administrators and
-- platform administrators, who are the only ones shown emails (so teachers cannot probe for addresses).

drop function if exists public.school_people(uuid, public.school_role);
create function public.school_people(p_school uuid, p_role public.school_role default null,
                                     p_search text default null, p_limit integer default null, p_offset integer default 0)
returns table (membership_id uuid, user_id uuid, full_name text, email text, avatar_url text, role public.school_role,
               status public.membership_status, student_number text, classes text[], joined_at timestamptz, total_count bigint)
language plpgsql stable security definer set search_path = '' as $$
#variable_conflict use_column
declare
  v_admin boolean;
  v_q text := nullif(btrim(left(coalesce(p_search, ''), 100)), '');
  v_like text;
begin
  perform private.require_user();
  if not (private.is_school_staff(p_school) or private.is_platform_admin()) then raise exception 'Not allowed' using errcode = '42501'; end if;
  v_admin := private.is_school_admin(p_school) or private.is_platform_admin();
  v_like := '%' || replace(replace(replace(v_q, '\', '\\'), '%', '\%'), '_', '\_') || '%';
  return query
    with hit as (
      select m.id as mid, m.user_id as uid, p.full_name as nm, case when v_admin then u.email::text end as em,
        p.avatar_url as av, m.role as rl, m.status as st, m.student_number as sn, m.created_at as joined,
        count(*) over () as total
      from public.school_memberships m
      join public.profiles p on p.id = m.user_id
      join auth.users u on u.id = m.user_id
      where m.school_id = p_school and (p_role is null or m.role = p_role) and m.status <> 'removed'
        and (v_q is null or p.full_name ilike v_like or m.student_number ilike v_like or (v_admin and u.email::text ilike v_like))
      order by p.full_name, m.id
      limit least(coalesce(p_limit, 10000), 10000) offset greatest(coalesce(p_offset, 0), 0)
    )
    -- Class names only for the rows on this page.
    select h.mid, h.uid, h.nm, h.em, h.av, h.rl, h.st, h.sn,
      array(select c.name from public.class_enrolments ce join public.school_classes c on c.id = ce.class_id
            where ce.user_id = h.uid and c.school_id = p_school and ce.status = 'active'
            union select c.name from public.class_teachers ct join public.school_classes c on c.id = ct.class_id
            where ct.user_id = h.uid and c.school_id = p_school),
      h.joined, h.total
    from hit h
    order by h.nm, h.mid;
end $$;
revoke execute on function public.school_people(uuid, public.school_role, text, integer, integer) from public, anon;
grant execute on function public.school_people(uuid, public.school_role, text, integer, integer) to authenticated;
