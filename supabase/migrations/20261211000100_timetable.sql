-- Phase 2.2 · Timetable and reminders, behind features.timetable (off by default).
--  * My week view on the calendar; the calendar also shows today's daily challenge, group meetings and the
--    student's own events (personal_events: only the owner can read them; at most limits.timetable.max_personal).
--  * Group meetings: group leaders and the class teacher schedule; members are told and see them in their timetable.
--  * Reminders (in-app + push, never email): live classes and group meetings 30 minutes before, own events at the
--    chosen time, deadlines 24 hours before. Each type can be turned off in Settings (learner_prefs.remind_*).
--    They run in the existing 5-minute job; no new schedule.
--  * Quiet hours (limits.quiet_hours, off by default; 21:00–06:00 Ghana time, editable): no phone push. Reminders
--    created then are held and pushed at the end of quiet hours if still useful; all notifications appear in the app at once.
-- Stored settings and switches are not touched.

insert into public.platform_settings (key, value, is_public, description) values
  ('features.timetable', 'false'::jsonb, true, 'Phase 2.2 · Timetable and reminders: My week view, group meetings, personal events, reminders 30 minutes before live classes and meetings')
on conflict (key) do nothing;

-- 1. New editable limits, added to the current defaults (nothing else changes).
do $do$
declare d jsonb := private.limit_defaults();
begin
  d := d || '{"timetable": {"enabled": true, "max_personal": 50}, "quiet_hours": {"enabled": false, "start_hour": 21, "end_hour": 6}}'::jsonb;
  execute format($f$create or replace function private.limit_defaults()
    returns jsonb language sql immutable set search_path = '' as $b$ select %L::jsonb $b$$f$, d::text);
end $do$;
insert into public.platform_settings (key, value, is_public, description)
select 'limits.' || k, '{}'::jsonb, true, 'Usage limits & switch (empty = defaults)' from unnest(array['timetable', 'quiet_hours']) k
on conflict (key) do nothing;

-- 2. Reminder choices (all on by default), on the existing per-learner preferences row.
alter table public.learner_prefs
  add column if not exists remind_live boolean not null default true,
  add column if not exists remind_deadlines boolean not null default true,
  add column if not exists remind_meetings boolean not null default true,
  add column if not exists remind_personal boolean not null default true;

create or replace function private.wants_reminder(p_user uuid, p_kind text)
returns boolean language sql stable security definer set search_path = '' as $$
  select coalesce((select case p_kind when 'live' then p.remind_live when 'deadlines' then p.remind_deadlines
                                      when 'meetings' then p.remind_meetings when 'personal' then p.remind_personal end
                     from public.learner_prefs p where p.user_id = p_user), true);
$$;

create or replace function public.my_reminder_prefs()
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('live', private.wants_reminder(auth.uid(), 'live'), 'deadlines', private.wants_reminder(auth.uid(), 'deadlines'),
    'meetings', private.wants_reminder(auth.uid(), 'meetings'), 'personal', private.wants_reminder(auth.uid(), 'personal'),
    'quiet', private.limits('quiet_hours'));
$$;

create or replace function public.set_reminder_prefs(p_live boolean default null, p_deadlines boolean default null, p_meetings boolean default null, p_personal boolean default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null then raise exception 'Please sign in' using errcode = '42501'; end if;
  insert into public.learner_prefs (user_id) values (auth.uid()) on conflict (user_id) do nothing;
  update public.learner_prefs set remind_live = coalesce(p_live, remind_live), remind_deadlines = coalesce(p_deadlines, remind_deadlines),
    remind_meetings = coalesce(p_meetings, remind_meetings), remind_personal = coalesce(p_personal, remind_personal), updated_at = now()
   where user_id = auth.uid();
  return public.my_reminder_prefs();
end $$;

-- 3. Personal events: private to their owner (no teacher or admin policy).
create table public.personal_events (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  title text not null check (char_length(btrim(title)) between 1 and 80),
  starts_at timestamptz not null,
  ends_at timestamptz,
  repeat_weekly boolean not null default false,
  repeat_until date,
  remind_minutes integer not null default 0 check (remind_minutes in (0, 10, 30, 60)),
  reminded_for timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (ends_at is null or (ends_at > starts_at and ends_at - starts_at <= interval '12 hours')),
  check (repeat_until is null or repeat_weekly)
);
create index personal_events_user_idx on public.personal_events (user_id, starts_at);
create index personal_events_remind_idx on public.personal_events (starts_at) where remind_minutes > 0;
alter table public.personal_events enable row level security;
create policy personal_events_own on public.personal_events for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
grant select, insert, update, delete on public.personal_events to authenticated;

create or replace function private.trg_personal_event_guard()
returns trigger language plpgsql security definer set search_path = '' as $$
declare v_max integer := coalesce(private.limit_value('timetable', 'max_personal'), 50)::integer;
begin
  if not private.feature_enabled('timetable') then raise exception 'The timetable is switched off' using errcode = '42501'; end if;
  if tg_op = 'INSERT' and not coalesce((private.limits('timetable') ->> 'enabled')::boolean, true) then
    raise exception 'Adding your own events is switched off for now' using errcode = '42501';
  end if;
  if tg_op = 'INSERT' and (select count(*) from public.personal_events where user_id = new.user_id) >= v_max then
    raise exception 'You can keep up to % of your own events. Delete an old one first.', v_max using errcode = '22023';
  end if;
  new.title := btrim(new.title);
  if new.repeat_until is not null and new.repeat_until > (new.starts_at at time zone 'Africa/Accra')::date + 366 then
    raise exception 'A weekly event can repeat for up to a year' using errcode = '22023';
  end if;
  if tg_op = 'UPDATE' and (new.starts_at is distinct from old.starts_at or new.remind_minutes is distinct from old.remind_minutes) then new.reminded_for := null; end if;
  new.updated_at := now();
  return new;
end $$;
create trigger personal_events_guard before insert or update on public.personal_events for each row execute function private.trg_personal_event_guard();

-- 4. Group meetings: leaders and the class teacher schedule; members (and those who manage the group) see them.
create table public.group_meetings (
  id uuid primary key default gen_random_uuid(),
  group_id uuid not null references public.study_groups (id) on delete cascade,
  title text not null check (char_length(btrim(title)) between 2 and 100),
  starts_at timestamptz not null,
  duration_minutes integer not null default 60 check (duration_minutes between 15 and 240),
  is_cancelled boolean not null default false,
  reminded_at timestamptz,
  created_by uuid not null default auth.uid() references auth.users (id) on delete cascade,
  created_at timestamptz not null default now()
);
create index group_meetings_group_idx on public.group_meetings (group_id, starts_at);
create index group_meetings_remind_idx on public.group_meetings (starts_at) where reminded_at is null and not is_cancelled;
alter table public.group_meetings enable row level security;
create policy group_meetings_select on public.group_meetings for select to authenticated
  using (private.is_group_member(group_id) or private.can_manage_group(group_id) or (select private.is_platform_admin()));
create policy group_meetings_insert on public.group_meetings for insert to authenticated
  with check (created_by = (select auth.uid()) and private.can_manage_group(group_id));
create policy group_meetings_update on public.group_meetings for update to authenticated
  using (private.can_manage_group(group_id)) with check (private.can_manage_group(group_id));
create policy group_meetings_delete on public.group_meetings for delete to authenticated
  using (private.can_manage_group(group_id));
grant select, insert, update, delete on public.group_meetings to authenticated;

create or replace function private.trg_group_meeting()
returns trigger language plpgsql security definer set search_path = '' as $$
declare r record; v_group text; v_when text;
begin
  if not private.feature_enabled('timetable') then raise exception 'The timetable is switched off' using errcode = '42501'; end if;
  if tg_op = 'INSERT' then
    if new.starts_at < now() - interval '5 minutes' then raise exception 'Choose a time that has not passed' using errcode = '22023'; end if;
    if (select count(*) from public.group_meetings m where m.group_id = new.group_id and not m.is_cancelled and m.starts_at > now()) >= 20 then
      raise exception 'A group can have up to 20 upcoming meetings' using errcode = '22023';
    end if;
  end if;
  if tg_op = 'UPDATE' and new.starts_at is distinct from old.starts_at then new.reminded_at := null; end if;
  new.title := btrim(new.title);
  select g.name into v_group from public.study_groups g where g.id = new.group_id;
  v_when := to_char(new.starts_at at time zone 'Africa/Accra', 'Dy DD Mon, HH24:MI');
  if tg_op = 'INSERT' or (new.is_cancelled and not old.is_cancelled) or (new.starts_at is distinct from old.starts_at and not new.is_cancelled) then
    for r in select m.user_id from public.study_group_members m where m.group_id = new.group_id and m.user_id <> coalesce(auth.uid(), new.created_by) loop
      perform private.notify(r.user_id, 'group_meeting',
        case when tg_op = 'INSERT' then 'Group meeting: ' when new.is_cancelled then 'Cancelled: ' else 'Moved: ' end || left(new.title, 90),
        coalesce(v_group, 'Your group') || ' · ' || v_when, '/connect/groups/' || new.group_id, jsonb_build_object('meeting_id', new.id, 'at', new.starts_at));
    end loop;
  end if;
  return new;
end $$;
create trigger group_meetings_notify before insert or update on public.group_meetings for each row execute function private.trg_group_meeting();

-- 5. Quiet hours for phone push (Ghana time). In-app notifications are never held.
create table private.push_held (
  notification_id uuid primary key references public.notifications (id) on delete cascade,
  user_id uuid not null,
  until timestamptz, -- after this the reminder is no longer useful and is dropped
  created_at timestamptz not null default now()
);
create index push_held_created_idx on private.push_held (created_at);
revoke all on private.push_held from public, anon, authenticated;

create or replace function private.quiet_now(p_at timestamptz default now())
returns boolean language sql stable security definer set search_path = '' as $$
  select coalesce((l ->> 'enabled')::boolean, false) and case when s = e then false when s < e then h >= s and h < e else h >= s or h < e end
    from (select private.limits('quiet_hours') l) x,
    lateral (select mod(greatest(0, coalesce((l ->> 'start_hour')::numeric, 21))::integer, 24) s,
                    mod(greatest(0, coalesce((l ->> 'end_hour')::numeric, 6))::integer, 24) e,
                    extract(hour from p_at at time zone 'Africa/Accra')::integer h) y;
$$;

create or replace function private.is_reminder_type(p_type text)
returns boolean language sql immutable set search_path = '' as $$
  select p_type in ('live_class_soon', 'assignment_deadline', 'assessment_deadline', 'reminder', 'group_meeting_soon', 'personal_reminder', 'daily_challenge');
$$;

-- The push itself, unchanged from 20261207000200 (moved here so held reminders can be sent later).
create or replace function private.push_send(p_n public.notifications)
returns void language plpgsql security definer set search_path = '' as $$
declare v_url text := private.config('api_url'); v_secret text := private.config('worker_secret'); v_subs jsonb; v_l jsonb; r jsonb;
begin
  if v_url is null or v_secret is null then return; end if;
  v_l := private.limits('push');
  if not coalesce((v_l ->> 'enabled')::boolean, true) then return; end if;
  select jsonb_agg(jsonb_build_object('endpoint', s.endpoint, 'keys', jsonb_build_object('p256dh', s.p256dh, 'auth', s.auth)))
    into v_subs from public.push_subscriptions s where s.user_id = p_n.user_id;
  if v_subs is null then return; end if;
  r := private.consume('push', (v_l ->> 'per_user_day')::numeric, p_n.user_id);
  if not (r ->> 'allowed')::boolean then return; end if;
  perform net.http_post(
    url := v_url || '/api/push/dispatch',
    body := jsonb_build_object('subscriptions', v_subs, 'notification',
      jsonb_build_object('id', p_n.id, 'title', p_n.title, 'body', coalesce(p_n.body, ''), 'link', coalesce(p_n.link, '/notifications'), 'type', p_n.type)),
    headers := jsonb_build_object('content-type', 'application/json', 'x-worker-secret', v_secret),
    timeout_milliseconds := 5000);
  return;
exception when others then
  return; -- push is best-effort; never block the notification itself
end $$;

create or replace function private.trg_push_dispatch()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if private.quiet_now() then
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

create or replace function private.push_release()
returns integer language plpgsql security definer set search_path = '' as $$
declare v_id uuid; v_until timestamptz; v_n public.notifications; n integer := 0;
begin
  if private.quiet_now() then return 0; end if;
  for v_id, v_until in select h.notification_id, h.until from private.push_held h order by h.created_at limit 500 loop
    delete from private.push_held where notification_id = v_id;
    select * into v_n from public.notifications where id = v_id;
    if found and v_n.read_at is null and (v_until is null or v_until > now()) then
      perform private.push_send(v_n);
      n := n + 1;
    end if;
  end loop;
  return n;
end $$;

-- 6. Reminders every 5 minutes (with the timetable on).
create or replace function private.timetable_tick()
returns integer language plpgsql security definer set search_path = '' as $$
declare v_n integer := 0; v_c integer; m record; r record; p record; v_occ timestamptz;
begin
  if not private.feature_enabled('timetable') then return 0; end if;
  -- live classes: once, 30 minutes before
  insert into public.notifications (user_id, type, title, body, link, data)
  select a.user_id, 'live_class_soon', 'Starting in 30 minutes: ' || s.title,
    to_char(s.starts_at at time zone 'Africa/Accra', 'HH24:MI') || ' GMT', '/learn/live/' || s.id,
    jsonb_build_object('session_id', s.id, 'reminder', '30', 'at', s.starts_at)
  from public.live_sessions s cross join lateral private.session_audience(s.id) a
  where s.status = 'scheduled' and s.starts_at > now() and s.starts_at <= now() + interval '30 minutes'
    and private.wants_reminder(a.user_id, 'live')
    and not exists (select 1 from public.notifications n where n.user_id = a.user_id and n.type = 'live_class_soon' and n.data ->> 'session_id' = s.id::text);
  get diagnostics v_c = row_count; v_n := v_n + v_c;
  -- group meetings: 30 minutes before
  for m in select gm.*, g.name as group_name from public.group_meetings gm join public.study_groups g on g.id = gm.group_id
            where gm.reminded_at is null and not gm.is_cancelled and gm.starts_at > now() and gm.starts_at <= now() + interval '30 minutes'
            order by gm.starts_at limit 200 for update of gm skip locked loop
    for r in select sm.user_id from public.study_group_members sm where sm.group_id = m.group_id and private.wants_reminder(sm.user_id, 'meetings') loop
      perform private.notify(r.user_id, 'group_meeting_soon', 'Group meeting in 30 minutes: ' || left(m.title, 80),
        m.group_name || ' · ' || to_char(m.starts_at at time zone 'Africa/Accra', 'HH24:MI') || '. Join the call from the group page.',
        '/connect/groups/' || m.group_id, jsonb_build_object('meeting_id', m.id, 'at', m.starts_at));
      v_n := v_n + 1;
    end loop;
    update public.group_meetings set reminded_at = now() where id = m.id;
  end loop;
  -- own events: at the chosen time before the next occurrence
  for p in select e.* from public.personal_events e
            where e.remind_minutes > 0 and (e.repeat_weekly or (e.starts_at > now() and e.starts_at <= now() + make_interval(mins => e.remind_minutes)))
            limit 2000 loop
    v_occ := case when not p.repeat_weekly then p.starts_at
                  else p.starts_at + make_interval(days => 7 * greatest(0, ceil(extract(epoch from (now() - p.starts_at)) / 604800)::integer)) end;
    if v_occ > now() and v_occ <= now() + make_interval(mins => p.remind_minutes) and p.reminded_for is distinct from v_occ
       and (p.repeat_until is null or (v_occ at time zone 'Africa/Accra')::date <= p.repeat_until)
       and private.wants_reminder(p.user_id, 'personal') then
      perform private.notify(p.user_id, 'personal_reminder', 'Coming up: ' || left(p.title, 80),
        to_char(v_occ at time zone 'Africa/Accra', 'HH24:MI'), '/calendar?d=' || to_char(v_occ at time zone 'Africa/Accra', 'YYYY-MM-DD'),
        jsonb_build_object('personal_event_id', p.id, 'at', v_occ));
      update public.personal_events set reminded_for = v_occ where id = p.id;
      v_n := v_n + 1;
    end if;
  end loop;
  return v_n;
end $$;

-- 7. Deadline reminders respect the Settings choice; live-class reminders move to the 5-minute job when the timetable is on.
--    (Copied from 20261127000100; the only changes are marked.)
CREATE OR REPLACE FUNCTION private.send_reminders()
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_n integer := 0; v_c integer; v_tt boolean := private.feature_enabled('timetable');
begin
  insert into public.notifications (user_id, type, title, body, link, data)
  select a.user_id, 'assignment_deadline', 'Due within 24 hours: ' || asg.title, null, '/learn/assignments/' || asg.id,
    jsonb_build_object('assignment_id', asg.id, 'reminder', 'due24', 'at', asg.due_at)
  from public.assignments asg cross join lateral private.audience(asg.course_id, asg.class_id) a
  where asg.status = 'published' and asg.due_at between now() and now() + interval '24 hours'
    and not exists (select 1 from public.assignment_submissions s where s.assignment_id = asg.id and s.user_id = a.user_id and s.status in ('submitted', 'graded'))
    and (not v_tt or private.wants_reminder(a.user_id, 'deadlines'))
    and not exists (select 1 from public.notifications n where n.user_id = a.user_id and n.type = 'assignment_deadline' and n.data ->> 'assignment_id' = asg.id::text);
  get diagnostics v_c = row_count; v_n := v_n + v_c;

  insert into public.notifications (user_id, type, title, body, link, data)
  select a.user_id, 'assessment_deadline', 'Closing within 24 hours: ' || asm.title, null, '/learn/assessments',
    jsonb_build_object('assessment_id', asm.id, 'reminder', 'close24', 'at', asm.closes_at)
  from public.assessments asm cross join lateral private.audience(asm.course_id, asm.class_id) a
  where asm.status = 'published' and asm.closes_at between now() and now() + interval '24 hours'
    and not exists (select 1 from public.assessment_attempts t where t.assessment_id = asm.id and t.user_id = a.user_id)
    and (not v_tt or private.wants_reminder(a.user_id, 'deadlines'))
    and not exists (select 1 from public.notifications n where n.user_id = a.user_id and n.type = 'assessment_deadline' and n.data ->> 'assessment_id' = asm.id::text);
  get diagnostics v_c = row_count; v_n := v_n + v_c;

  -- 2.2: with the timetable on, live classes get one reminder 30 minutes before (private.timetable_tick, every 5 minutes)
  if not v_tt then
  insert into public.notifications (user_id, type, title, body, link, data)
    select a.user_id, 'live_class_soon', 'Starting within the hour: ' || s.title,
      to_char(s.starts_at at time zone 'Africa/Accra', 'HH24:MI') || ' GMT', '/learn/live/' || s.id,
      jsonb_build_object('session_id', s.id, 'reminder', 'soon')
    from public.live_sessions s cross join lateral private.session_audience(s.id) a
    where s.status = 'scheduled' and s.starts_at between now() and now() + interval '65 minutes'
      and not exists (select 1 from public.notifications n where n.user_id = a.user_id and n.type = 'live_class_soon' and n.data ->> 'session_id' = s.id::text);
  get diagnostics v_c = row_count; v_n := v_n + v_c;
  end if;
  return v_n;
end $function$;

-- 8. The calendar: everything before, plus challenges, group meetings and own events (with the timetable on).
create or replace function public.my_calendar(p_from timestamptz, p_to timestamptz)
returns table (kind text, id uuid, title text, starts_at timestamptz, ends_at timestamptz, context text, link text, status text)
language sql stable security definer set search_path = '' as $$
  select 'live', s.id, s.title, s.starts_at, s.starts_at + make_interval(mins => s.duration_minutes), coalesce(c.title, k.name, g.name), '/learn/live/' || s.id, s.status
  from public.live_sessions s left join public.courses c on c.id = s.course_id left join public.school_classes k on k.id = s.class_id
    left join public.study_groups g on g.id = s.group_id
  where s.starts_at between p_from and p_to and private.can_view_session(s.id)
  union all
  select 'assignment', a.id, a.title, a.due_at, a.due_at, coalesce(c.title, k.name),
    case when private.can_manage_assignment(a.id) then '/teach/assignments/' || a.id else '/learn/assignments/' || a.id end, a.status::text
  from public.assignments a left join public.courses c on c.id = a.course_id left join public.school_classes k on k.id = a.class_id
  where a.due_at between p_from and p_to and a.status = 'published' and (private.can_submit_assignment(a.id) or private.can_manage_assignment(a.id))
  union all
  select 'assessment', a.id, a.title, coalesce(a.closes_at, a.opens_at), a.closes_at, coalesce(c.title, k.name),
    case when private.can_manage_assessment(a.id) then '/teach/assessments/' || a.id else '/learn/assessments/' || a.id end, a.status::text
  from public.assessments a left join public.courses c on c.id = a.course_id left join public.school_classes k on k.id = a.class_id
  where coalesce(a.closes_at, a.opens_at) between p_from and p_to and a.status = 'published' and (private.can_take_assessment(a.id) or private.can_manage_assessment(a.id))
  union all
  select 'event:' || e.kind, e.id, e.title, e.starts_at, e.ends_at, coalesce(k.name, c.title) || coalesce(' · ' || e.location, ''),
    case when e.class_id is not null then (case when private.can_manage_class(e.class_id) then '/teach/classes/' else '/learn/classes/' end) || e.class_id
         else (case when private.can_manage_course(e.course_id) then '/teach/courses/' else '/learn/courses/' end) || e.course_id end,
    case when e.is_cancelled then 'cancelled' else 'scheduled' end
  from public.class_events e left join public.school_classes k on k.id = e.class_id left join public.courses c on c.id = e.course_id
  where e.starts_at between p_from and p_to
    and (e.created_by = (select auth.uid()) or private.in_scope(e.class_id, e.course_id) or (e.class_id is not null and private.can_manage_class(e.class_id)))
  union all
  select 'term', t.id, t.name || ' begins', t.starts_on::timestamptz, t.ends_on::timestamptz, sc.name, null, null
  from public.academic_terms t join public.schools sc on sc.id = t.school_id
  where t.starts_on between p_from::date and p_to::date and private.is_school_member(t.school_id)
  union all
  -- 2.2 · today's daily challenge (students in the class; the class's teachers)
  select 'challenge', c.id, c.title, c.opens_at, c.closes_at, k.name,
    case when private.can_manage_class(c.class_id) then '/teach/classes/' || c.class_id || '?tab=challenges' else '/learn/challenges/' || c.id end,
    case when exists (select 1 from public.daily_challenge_attempts t where t.challenge_id = c.id and t.user_id = (select auth.uid()) and t.submitted_at is not null) then 'done' else 'scheduled' end
  from public.daily_challenges c join public.school_classes k on k.id = c.class_id
  where private.feature_enabled('timetable') and private.feature_enabled('daily_challenges') and c.opens_at between p_from and p_to
    and (private.can_manage_class(c.class_id) or exists (select 1 from public.class_enrolments e where e.class_id = c.class_id and e.user_id = (select auth.uid()) and e.status = 'active'))
  union all
  -- 2.2 · group meetings
  select 'meeting', m.id, m.title, m.starts_at, m.starts_at + make_interval(mins => m.duration_minutes), g.name, '/connect/groups/' || g.id,
    case when m.is_cancelled then 'cancelled' else 'scheduled' end
  from public.group_meetings m join public.study_groups g on g.id = m.group_id
  where private.feature_enabled('timetable') and m.starts_at between p_from and p_to and (private.is_group_member(m.group_id) or private.can_manage_group(m.group_id))
  union all
  -- 2.2 · my own events (weekly ones repeated across the range)
  select 'personal', p.id, p.title, o.at, o.at + coalesce(p.ends_at - p.starts_at, interval '0'), 'My event', '/calendar?d=' || to_char(o.at at time zone 'Africa/Accra', 'YYYY-MM-DD'), 'scheduled'
  from public.personal_events p
  cross join lateral (
    select p.starts_at + make_interval(days => 7 * k) as at
      from generate_series(case when p.repeat_weekly then greatest(0, ceil(extract(epoch from (p_from - p.starts_at)) / 604800)::integer) else 0 end,
                           case when p.repeat_weekly then least(520, floor(extract(epoch from (p_to - p.starts_at)) / 604800)::integer) else 0 end) k) o
  where private.feature_enabled('timetable') and p.user_id = (select auth.uid())
    and o.at between p_from and p_to and (p.repeat_until is null or (o.at at time zone 'Africa/Accra')::date <= p.repeat_until)
  order by 4;
$$;

revoke execute on function private.wants_reminder(uuid, text), private.quiet_now(timestamptz), private.is_reminder_type(text),
  private.push_send(public.notifications), private.push_release(), private.timetable_tick(), private.send_reminders() from public, anon, authenticated;
grant execute on function public.my_reminder_prefs(), public.set_reminder_prefs(boolean, boolean, boolean, boolean) to authenticated;
revoke execute on function public.my_reminder_prefs(), public.set_reminder_prefs(boolean, boolean, boolean, boolean) from anon;

-- Jobs: the existing 5-minute job also sends timetable reminders and releases held pushes (no new schedule).
do $$ begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('profjero-edu-scheduled-posts', '*/5 * * * *',
      'select private.publish_scheduled(); select private.challenge_tick(); select private.timetable_tick(); select private.push_release()');
    perform cron.schedule('pje-usage-cleanup', '17 2 * * *', 'select private.cleanup_usage_counters(); select private.purge_course_bin(); select private.cleanup_email(); delete from private.push_held where created_at < now() - interval ''2 days''');
  end if;
exception when others then raise notice 'timetable jobs not updated: %', sqlerrm;
end $$;
