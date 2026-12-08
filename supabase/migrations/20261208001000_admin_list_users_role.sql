-- 1.9a Pagination: admin_list_users can filter by role, so the admin Teachers list asks the server for one
-- page of teachers instead of loading 200 accounts and keeping the teachers on the phone (which also hid
-- every teacher beyond the first 200 accounts). Same checks and columns as before; p_role is optional.
drop function if exists public.admin_list_users(text, integer, integer);
create function public.admin_list_users(p_search text default null, p_limit integer default 50, p_offset integer default 0, p_role public.app_role default null)
returns table (user_id uuid, email text, full_name text, status public.account_status, roles public.app_role[],
               email_confirmed boolean, created_at timestamptz, last_sign_in_at timestamptz, total_count bigint)
language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.require_admin();
  return query
    select u.id, u.email::text, p.full_name, p.status,
      array(select r.role from public.user_roles r where r.user_id = u.id order by r.role),
      u.email_confirmed_at is not null, u.created_at, u.last_sign_in_at, count(*) over ()
    from auth.users u join public.profiles p on p.id = u.id
    where (p_search is null or u.email ilike '%' || p_search || '%' or p.full_name ilike '%' || p_search || '%')
      and (p_role is null or exists (select 1 from public.user_roles r where r.user_id = u.id and r.role = p_role))
    order by u.created_at desc, u.id
    limit least(greatest(p_limit, 1), 200) offset greatest(p_offset, 0);
end $$;
revoke execute on function public.admin_list_users(text, integer, integer, public.app_role) from public, anon;
grant execute on function public.admin_list_users(text, integer, integer, public.app_role) to authenticated;
