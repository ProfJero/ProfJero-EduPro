-- Phase 1.4 · Group calls on meet.jit.si, behind features.group_calls (off by default).
-- * Each study group gets one hard-to-guess Jitsi room, kept in the private schema (never in public group data).
-- * Only group leaders (and the group's creator), the class/course teacher and admins can start a call
--   (private.can_manage_group). Any member can join a call that is running.
-- * Starting a call posts one short message in the group chat (at most once per 15 minutes), so the
--   teacher can see when calls start. Nothing else is stored: no call history, join lists or recordings.
-- * A call counts as running for 2 hours after it starts, or until a leader or teacher ends it.

insert into public.platform_settings (key, value, is_public, description)
values ('features.group_calls', 'false'::jsonb, true, 'Phase 1.4 · Group video calls on meet.jit.si: leaders and the class teacher start a call, members join in a new tab with microphone and camera off')
on conflict (key) do nothing;

create table if not exists private.group_call_rooms (
  group_id uuid primary key references public.study_groups (id) on delete cascade,
  room text not null unique check (room ~ '^ProfJeroEdu-Group-[a-z0-9]{16}$'),
  started_at timestamptz,
  started_by uuid references auth.users (id) on delete set null,
  ended_at timestamptz,
  posted_at timestamptz
);
revoke all on private.group_call_rooms from public, anon, authenticated;

create or replace function private.group_call_state(p_group uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'running', r.started_at is not null and r.ended_at is null and r.started_at > now() - interval '2 hours',
    'room_url', case when r.started_at is not null and r.ended_at is null and r.started_at > now() - interval '2 hours'
                     then 'https://meet.jit.si/' || r.room end,
    'started_at', r.started_at,
    'started_by', (select coalesce(nullif(p.display_name, ''), p.full_name) from public.profiles p where p.id = r.started_by),
    'can_start', private.can_manage_group(p_group))
  from (select 1) x left join private.group_call_rooms r on r.group_id = p_group
$$;

-- Members (and leaders/teacher/admin) ask whether a call is running; the room link is only returned while it is.
create or replace function public.group_call(p_group uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if not private.feature_enabled('group_calls') then raise exception 'Group calls are switched off' using errcode = '42501'; end if;
  if not (private.is_group_member(p_group) or private.can_manage_group(p_group)) then
    raise exception 'Only members of this group can join its calls' using errcode = '42501';
  end if;
  return private.group_call_state(p_group);
end $$;

create or replace function public.start_group_call(p_group uuid)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare r private.group_call_rooms; v_name text;
begin
  if not private.feature_enabled('group_calls') then raise exception 'Group calls are switched off' using errcode = '42501'; end if;
  if not private.can_manage_group(p_group) then
    raise exception 'Only group leaders and the class teacher can start a call' using errcode = '42501';
  end if;
  insert into private.group_call_rooms (group_id, room)
  values (p_group, 'ProfJeroEdu-Group-' || substr(regexp_replace(lower(encode(extensions.gen_random_bytes(24), 'base64')), '[^a-z0-9]', '', 'g'), 1, 16))
  on conflict (group_id) do nothing;
  select * into r from private.group_call_rooms where group_id = p_group for update;
  if r.started_at is null or r.ended_at is not null or r.started_at <= now() - interval '2 hours' then
    update private.group_call_rooms set started_at = now(), started_by = auth.uid(), ended_at = null where group_id = p_group;
  end if;
  if r.posted_at is null or r.posted_at < now() - interval '15 minutes' then
    select coalesce(nullif(p.display_name, ''), p.full_name, 'Someone') into v_name from public.profiles p where p.id = auth.uid();
    insert into public.classroom_messages (room_type, room_id, user_id, kind, body)
    values ('group', p_group, auth.uid(), 'message', '📞 ' || coalesce(v_name, 'Someone') || ' started a group call. Tap “Join call” on the group page to join.');
    update private.group_call_rooms set posted_at = now() where group_id = p_group;
  end if;
  return private.group_call_state(p_group);
end $$;

create or replace function public.end_group_call(p_group uuid)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
begin
  if not private.can_manage_group(p_group) then
    raise exception 'Only group leaders and the class teacher can end a call' using errcode = '42501';
  end if;
  update private.group_call_rooms set ended_at = now() where group_id = p_group and ended_at is null;
  return private.group_call_state(p_group);
end $$;

-- If the link has been shared outside the group, a leader or the teacher makes a new one (this also ends the call).
create or replace function public.new_group_call_link(p_group uuid)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
begin
  if not private.can_manage_group(p_group) then
    raise exception 'Only group leaders and the class teacher can change the call link' using errcode = '42501';
  end if;
  update private.group_call_rooms
     set room = 'ProfJeroEdu-Group-' || substr(regexp_replace(lower(encode(extensions.gen_random_bytes(24), 'base64')), '[^a-z0-9]', '', 'g'), 1, 16),
         ended_at = now()
   where group_id = p_group;
  return private.group_call_state(p_group);
end $$;

revoke all on function public.group_call(uuid), public.start_group_call(uuid), public.end_group_call(uuid), public.new_group_call_link(uuid) from public, anon;
grant execute on function public.group_call(uuid), public.start_group_call(uuid), public.end_group_call(uuid), public.new_group_call_link(uuid) to authenticated;
revoke all on function private.group_call_state(uuid) from public, anon, authenticated;
