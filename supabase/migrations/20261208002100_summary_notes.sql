-- Phase 1.2 · Summary notes and lesson Key points, behind features.summary_notes (off by default).
-- * student_notes: a student's own plain-text notes, optionally on a course and lesson. Only the writer can read
--   or change them (no teacher or admin access: learners are minors). Caps in limits.summary_notes, enforced here.
-- * A note keeps the course's title, so it still says where it came from if the course is removed.
-- * lesson_key_points: a teacher's "Key points" summary per lesson (plain text, up to 2,000 characters), readable by
--   whoever can read the lesson content.

insert into public.platform_settings (key, value, is_public, description)
values ('features.summary_notes', 'false'::jsonb, true, 'Phase 1.2 · Summary notes: students write their own notes (My notes, a Notes tab on lessons, Listen), and teachers add Key points to lessons')
on conflict (key) do nothing;

create or replace function private.limit_defaults()
returns jsonb language sql immutable set search_path = '' as $$
  select '{
    "ai":           {"enabled": true,  "per_user_day": 20, "teacher_per_day": 40, "platform_day": 1500, "max_message_chars": 4000, "max_output_tokens": 8000},
    "uploads":      {"enabled": true,  "per_user_day": 20, "avatar_mb": 2, "course_media_mb": 50, "submission_mb": 10},
    "code_runner":  {"enabled": true,  "per_user_day": 60},
    "push":         {"enabled": true,  "per_user_day": 40},
    "email":        {"enabled": false, "platform_day": 250},
    "messages":     {"enabled": true,  "per_user_day": 300, "max_chars": 4000},
    "discussions":  {"enabled": true,  "per_user_day": 5},
    "presence":     {"enabled": true},
    "error_reports":{"enabled": true,  "per_device_hour": 5, "keep_days": 14},
    "question_import": {"enabled": true, "max_rows": 200},
    "live_monitor": {"enabled": true, "interval_seconds": 20, "pause_minutes": 60},
    "integrity_alerts": {"enabled": false, "minutes_between": 10},
    "summary_notes": {"enabled": true, "max_total_chars": 100000, "max_note_chars": 20000}
  }'::jsonb;
$$;
insert into public.platform_settings (key, value, is_public, description)
values ('limits.summary_notes', '{}'::jsonb, true, 'Usage limits & switch (empty = defaults)')
on conflict (key) do nothing;

-- ---------------------------------------------------------------------------
-- Student notes
create table if not exists public.student_notes (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  course_id uuid references public.courses (id) on delete set null,
  lesson_id uuid references public.lessons (id) on delete set null,
  course_title text check (char_length(course_title) <= 200),
  title text not null check (char_length(btrim(title)) between 1 and 120),
  body text not null default '' check (char_length(body) <= 50000),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists student_notes_owner_idx on public.student_notes (owner_id, updated_at desc);
create index if not exists student_notes_lesson_idx on public.student_notes (owner_id, lesson_id) where lesson_id is not null;
create index if not exists student_notes_course_idx on public.student_notes (course_id) where course_id is not null;
create index if not exists student_notes_lesson_fk_idx on public.student_notes (lesson_id) where lesson_id is not null;

alter table public.student_notes enable row level security;
drop policy if exists student_notes_own on public.student_notes;
create policy student_notes_own on public.student_notes for all to authenticated
  using (owner_id = (select auth.uid())) with check (owner_id = (select auth.uid()));
revoke all on public.student_notes from anon;
grant select, insert, update, delete on public.student_notes to authenticated;

-- Rules for a student's write: switch on, caps, and only courses and lessons the student can open.
create or replace function private.guard_student_note()
returns trigger language plpgsql security definer set search_path = '' as $$
declare v_total numeric; v_max_total numeric; v_max_note numeric; v_used bigint; v_lesson_course uuid;
begin
  -- A course or lesson was removed (on delete set null, run as whoever deleted it): keep the note as it is.
  if tg_op = 'UPDATE' and new.owner_id = old.owner_id and new.title = old.title and new.body = old.body
     and (new.course_id is not distinct from old.course_id or new.course_id is null)
     and (new.lesson_id is not distinct from old.lesson_id or new.lesson_id is null)
     and (new.course_id is distinct from old.course_id or new.lesson_id is distinct from old.lesson_id)
     and (auth.uid() is null or auth.uid() <> old.owner_id) then
    new.course_title := old.course_title;
    return new;
  end if;
  if not (private.feature_enabled('summary_notes') and private.feature_on('summary_notes')) then
    raise exception 'Notes are switched off for now' using errcode = '42501';
  end if;
  if new.owner_id is distinct from auth.uid() then raise exception 'Not your note' using errcode = '42501'; end if;
  new.title := btrim(new.title);
  new.updated_at := now();
  if tg_op = 'UPDATE' then new.created_at := old.created_at; end if;

  if new.lesson_id is not null and new.course_id is null then
    select l.course_id into new.course_id from public.lessons l where l.id = new.lesson_id;
    if new.course_id is null then raise exception 'Lesson not found' using errcode = 'P0002'; end if;
  end if;
  if tg_op = 'INSERT' or new.course_id is distinct from old.course_id or new.lesson_id is distinct from old.lesson_id then
    if new.course_id is not null then
      if not private.can_view_course(new.course_id) then raise exception 'You can only add notes to courses you can open' using errcode = '42501'; end if;
      select c.title into new.course_title from public.courses c where c.id = new.course_id;
    else
      new.course_title := null;
    end if;
    if new.lesson_id is not null then
      select l.course_id into v_lesson_course from public.lessons l where l.id = new.lesson_id;
      if v_lesson_course is distinct from new.course_id or not private.can_access_lesson_content(new.lesson_id) then
        raise exception 'You can only add notes to lessons you can open' using errcode = '42501';
      end if;
    end if;
  else
    new.course_title := old.course_title;
  end if;

  v_max_note := coalesce(private.limit_value('summary_notes', 'max_note_chars'), 20000);
  v_max_total := coalesce(private.limit_value('summary_notes', 'max_total_chars'), 100000);
  if char_length(new.body) > v_max_note then
    raise exception 'A note can be up to % characters. Split it into two notes.', to_char(v_max_note, 'FM999,999,999') using errcode = '22023';
  end if;
  -- Serialise one student's writes so two tabs cannot both slip under the cap.
  perform pg_advisory_xact_lock(hashtext('student_notes:' || new.owner_id::text));
  select coalesce(sum(char_length(n.title) + char_length(n.body)), 0) into v_used
    from public.student_notes n where n.owner_id = new.owner_id and n.id <> new.id;
  v_total := v_used + char_length(new.title) + char_length(new.body);
  -- Shortening a note is always allowed, even above a lowered cap.
  if v_total > v_max_total and not (tg_op = 'UPDATE' and char_length(new.title) + char_length(new.body) <= char_length(old.title) + char_length(old.body)) then
    raise exception 'You have used % of % characters for notes. Delete or shorten a note first.',
      to_char(v_used, 'FM999,999,999'), to_char(v_max_total, 'FM999,999,999') using errcode = '22023';
  end if;
  return new;
end $$;
drop trigger if exists student_notes_guard on public.student_notes;
create trigger student_notes_guard before insert or update on public.student_notes
  for each row execute function private.guard_student_note();

-- Space used, for the "12,400 of 100,000 characters" line.
create or replace function public.my_notes_usage()
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'used', coalesce((select sum(char_length(n.title) + char_length(n.body)) from public.student_notes n where n.owner_id = (select auth.uid())), 0),
    'max_total', coalesce(private.limit_value('summary_notes', 'max_total_chars'), 100000),
    'max_note', coalesce(private.limit_value('summary_notes', 'max_note_chars'), 20000),
    'enabled', private.feature_enabled('summary_notes') and private.feature_on('summary_notes'));
$$;
revoke execute on function public.my_notes_usage() from public, anon;
grant execute on function public.my_notes_usage() to authenticated;

-- ---------------------------------------------------------------------------
-- Lesson Key points (teacher-written)
create table if not exists public.lesson_key_points (
  lesson_id uuid primary key references public.lessons (id) on delete cascade,
  body text not null check (char_length(btrim(body)) between 1 and 2000),
  updated_by uuid references auth.users (id) on delete set null default auth.uid(),
  updated_at timestamptz not null default now()
);
alter table public.lesson_key_points enable row level security;
-- Visitors may open preview lessons, so this check must be callable without signing in.
create or replace function private.key_points_readable(p_lesson uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select (private.feature_enabled('summary_notes') and private.can_access_lesson_content(p_lesson))
      or exists (select 1 from public.lessons l where l.id = p_lesson and private.can_manage_course(l.course_id));
$$;
revoke execute on function private.key_points_readable(uuid) from public;
grant execute on function private.key_points_readable(uuid) to anon, authenticated;
drop policy if exists key_points_read on public.lesson_key_points;
create policy key_points_read on public.lesson_key_points for select to anon, authenticated
  using (private.key_points_readable(lesson_id));
drop policy if exists key_points_write on public.lesson_key_points;
create policy key_points_write on public.lesson_key_points for all to authenticated
  using (exists (select 1 from public.lessons l where l.id = lesson_id and private.can_manage_course(l.course_id)))
  with check (exists (select 1 from public.lessons l where l.id = lesson_id and private.can_manage_course(l.course_id)));
revoke all on public.lesson_key_points from anon;
grant select on public.lesson_key_points to anon;
grant select, insert, update, delete on public.lesson_key_points to authenticated;
drop trigger if exists lesson_key_points_touch on public.lesson_key_points;
create trigger lesson_key_points_touch before update on public.lesson_key_points
  for each row execute function private.touch_updated_at();
