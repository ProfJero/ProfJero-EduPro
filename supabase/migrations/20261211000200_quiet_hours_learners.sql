-- 2.2 change: quiet hours apply to learners only. Teachers, school admins, platform admins and the owner
-- get their phone notifications at once, at any hour. Someone who is both (e.g. a teacher who is also
-- enrolled in a course) counts as staff.

create or replace function private.quiet_applies(p_user uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select not exists (
    select 1 from public.user_roles r
    where r.user_id = p_user and r.role in ('teacher', 'school_admin', 'platform_admin', 'owner')
  ) and not exists (
    select 1 from public.school_memberships m
    where m.user_id = p_user and m.role in ('teacher', 'school_admin')
  );
$$;
revoke all on function private.quiet_applies(uuid) from public, anon, authenticated;

create or replace function private.trg_push_dispatch()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if private.quiet_now() and private.quiet_applies(new.user_id) then
    if private.is_reminder_type(new.type) then
      insert into private.push_held (notification_id, user_id, until)
      values (new.id, new.user_id, nullif(new.data ->> 'at', '')::timestamptz) on conflict do nothing;
    end if;
    return new; -- other notifications stay in the app only during quiet hours
  end if;
  perform private.push_send(new);
  return new;
exception when others then
  return new; -- push is best-effort; never block the notification itself
end $$;

-- The Settings note only mentions quiet hours to people they apply to.
create or replace function public.my_reminder_prefs()
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('live', private.wants_reminder(auth.uid(), 'live'), 'deadlines', private.wants_reminder(auth.uid(), 'deadlines'),
    'meetings', private.wants_reminder(auth.uid(), 'meetings'), 'personal', private.wants_reminder(auth.uid(), 'personal'),
    'quiet', case when private.quiet_applies(auth.uid()) then private.limits('quiet_hours') else '{"enabled": false}'::jsonb end);
$$;
