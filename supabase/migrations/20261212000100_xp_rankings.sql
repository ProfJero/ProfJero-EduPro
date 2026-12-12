-- Phase 2.3 · XP and rankings, behind features.xp_rankings (off by default).
--  * XP, each counted once (editable in limits.xp): lesson completed 10 (at most 100 lesson XP a day),
--    daily challenge done 10 (+5 if all correct), assessment or assignment handed in 20 (first submission only),
--    helpful answer 5 when the asker accepts it or a teacher marks it helpful (at most 25 helpful XP a day).
--  * Each gain is a row in xp_events (kept 35 days, removed by the existing nightly cleanup). The all-time total
--    is the XP that already exists (user_progress.xp). XP never touches marks or the gradebook.
--  * Rankings per class: this week (Monday 00:00 Ghana time to Sunday) and all time. Learners see the top 10
--    and their own place; teachers see the whole class. Teachers and admins are never ranked.
--  * One "Hide my name" for every board: class rankings, the challenge board and the Arena.
-- With the switch off, XP works exactly as before. Stored settings and switches are not touched.

insert into public.platform_settings (key, value, is_public, description) values
  ('features.xp_rankings', 'false'::jsonb, true, 'Phase 2.3 · XP and rankings: XP for lessons, challenges, hand-ins and helpful answers; weekly and all-time class rankings')
on conflict (key) do nothing;

-- 1. Editable points and daily caps, added to the current defaults (nothing else changes).
do $do$
declare d jsonb := private.limit_defaults();
begin
  d := d || '{"xp": {"enabled": true, "lesson": 10, "lesson_day_cap": 100, "challenge": 10, "challenge_perfect": 5, "assessment": 20, "helpful": 5, "helpful_day_cap": 25}}'::jsonb;
  execute format($f$create or replace function private.limit_defaults()
    returns jsonb language sql immutable set search_path = '' as $b$ select %L::jsonb $b$$f$, d::text);
end $do$;
insert into public.platform_settings (key, value, is_public, description)
values ('limits.xp', '{}'::jsonb, true, 'Usage limits & switch (empty = defaults)')
on conflict (key) do nothing;

-- 2. XP gains. One row per thing done, so nothing can be counted twice.
create table public.xp_events (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  reason text not null check (reason in ('lesson', 'challenge', 'challenge_perfect', 'assessment', 'helpful')),
  ref_id uuid not null,
  points integer not null check (points between 0 and 1000),
  created_at timestamptz not null default now(),
  unique (user_id, reason, ref_id)
);
create index xp_events_created_idx on public.xp_events (created_at);
alter table public.xp_events enable row level security;
create policy xp_events_own on public.xp_events for select to authenticated using (user_id = (select auth.uid()));
revoke all on public.xp_events from anon, authenticated;
grant select on public.xp_events to authenticated;

-- A plain learner: no teacher or admin role anywhere. Only they are ranked.
create or replace function private.learner_only(p_user uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select not exists (select 1 from public.user_roles r where r.user_id = p_user and r.role in ('teacher', 'school_admin', 'platform_admin', 'owner'))
     and not exists (select 1 from public.school_memberships m where m.user_id = p_user and m.role in ('teacher', 'school_admin'));
$$;

create or replace function private.xp_on()
returns boolean language sql stable security definer set search_path = '' as $$
  select private.feature_enabled('xp_rankings') and private.feature_on('xp');
$$;

-- Gives XP once per (reason, thing), within the daily caps. Returns the points given.
create or replace function private.award_xp(p_user uuid, p_reason text, p_ref uuid)
returns integer language plpgsql security definer set search_path = '' as $$
declare v_pts integer; v_cap numeric; v_used integer; v_id bigint;
begin
  if p_user is null or p_ref is null or not private.xp_on() then return 0; end if;
  v_pts := coalesce(private.limit_value('xp', p_reason), 0)::integer;
  if v_pts <= 0 then return 0; end if;
  -- one learner at a time, so two quick taps cannot both slip under the cap
  insert into public.user_progress (user_id) values (p_user) on conflict do nothing;
  perform 1 from public.user_progress where user_id = p_user for update;
  if exists (select 1 from public.xp_events where user_id = p_user and reason = p_reason and ref_id = p_ref) then return 0; end if;
  v_cap := case p_reason when 'lesson' then private.limit_value('xp', 'lesson_day_cap') when 'helpful' then private.limit_value('xp', 'helpful_day_cap') end;
  if v_cap is not null then
    select coalesce(sum(points), 0) into v_used from public.xp_events
     where user_id = p_user and reason = p_reason and created_at >= (private.accra_today()::timestamp at time zone 'Africa/Accra');
    v_pts := least(v_pts, greatest(v_cap::integer - v_used, 0));
    if v_pts <= 0 then return 0; end if; -- not recorded: the same thing can still earn XP on another day
  end if;
  insert into public.xp_events (user_id, reason, ref_id, points) values (p_user, p_reason, p_ref, v_pts)
  on conflict do nothing returning id into v_id;
  if v_id is null then return 0; end if;
  perform private.add_xp(p_user, v_pts);
  return v_pts;
end $$;

-- 3. Where XP comes from. With the switch off, the old rules apply unchanged.
create or replace function private.trg_activity_xp()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if private.xp_on() then
    if new.kind = 'lesson_completed' then perform private.award_xp(new.user_id, 'lesson', new.lesson_id);
    elsif new.kind in ('course_completed', 'enrolled') and not exists (
      select 1 from public.learning_activity a where a.user_id = new.user_id and a.kind = new.kind and a.course_id = new.course_id and a.id <> new.id) then
      perform private.add_xp(new.user_id, case new.kind when 'course_completed' then 100 else 5 end); -- once per course
    end if;
  else
    perform private.add_xp(new.user_id, case new.kind when 'lesson_completed' then 10 when 'course_completed' then 100 when 'enrolled' then 5 else 0 end);
  end if;
  if new.kind = 'lesson_completed' then perform private.award_badge(new.user_id, 'first_steps'); end if;
  if new.kind = 'course_completed' then perform private.award_badge(new.user_id, 'course_finisher'); end if;
  return new;
end $$;

-- Helpful: only when the person who asked, or someone who runs the room, marks it.
create or replace function private.trg_reaction_badge()
returns trigger language plpgsql security definer set search_path = '' as $$
declare v_m public.classroom_messages; v_asker uuid;
begin
  select * into v_m from public.classroom_messages where id = new.message_id;
  if new.kind = 'helpful' then
    if private.xp_on() then
      select user_id into v_asker from public.classroom_messages where id = v_m.parent_id;
      if new.user_id = v_asker or private.can_moderate_room(v_m.room_type, v_m.room_id) then
        perform private.award_xp(v_m.user_id, 'helpful', v_m.id);
      end if;
    else
      perform private.add_xp(v_m.user_id, 5);
    end if;
    if (select count(*) from public.message_reactions r join public.classroom_messages m on m.id = r.message_id where m.user_id = v_m.user_id and r.kind = 'helpful') >= 10 then
      perform private.award_badge(v_m.user_id, 'helper');
    end if;
  end if;
  return new;
end $$;

-- An accepted answer counts as helpful (once per answer, whoever marked it first).
create or replace function private.trg_answer_accepted_xp()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  perform private.award_xp(new.user_id, 'helpful', new.id);
  return new;
end $$;
create trigger classroom_messages_accepted_xp after update of is_accepted on public.classroom_messages
  for each row when (new.is_accepted and not old.is_accepted) execute function private.trg_answer_accepted_xp();

-- Daily challenge handed in (practice only: XP, never marks).
create or replace function private.trg_challenge_xp()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  perform private.award_xp(new.user_id, 'challenge', new.challenge_id);
  if new.total > 0 and new.correct = new.total then perform private.award_xp(new.user_id, 'challenge_perfect', new.challenge_id); end if;
  return new;
end $$;
create trigger daily_challenge_attempts_xp after update of submitted_at on public.daily_challenge_attempts
  for each row when (old.submitted_at is null and new.submitted_at is not null) execute function private.trg_challenge_xp();

-- Quiz, test or exam handed in: first submission only (extra attempts add nothing).
create or replace function private.trg_attempt_xp()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.status in ('submitted', 'graded') and (tg_op = 'INSERT' or old.status = 'in_progress') then
    perform private.award_xp(new.user_id, 'assessment', new.assessment_id);
  end if;
  return new;
end $$;
create trigger assessment_attempts_xp after insert or update of status on public.assessment_attempts
  for each row execute function private.trg_attempt_xp();

-- Assignment handed in: first submission only.
create or replace function private.trg_submission_xp()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.status in ('submitted', 'graded', 'returned') and (tg_op = 'INSERT' or old.status = 'draft') then
    perform private.award_xp(new.user_id, 'assessment', new.assignment_id);
  end if;
  return new;
end $$;
create trigger assignment_submissions_xp after insert or update of status on public.assignment_submissions
  for each row execute function private.trg_submission_xp();

-- 4. One "Hide my name" for all boards. Anyone hidden on either board today stays hidden.
insert into public.learner_prefs (user_id, hide_name)
select p.id, true from public.profiles p where p.leaderboard_opt_out
on conflict (user_id) do update set hide_name = true, updated_at = now();
update public.profiles p set leaderboard_opt_out = true
  from public.learner_prefs lp where lp.user_id = p.id and lp.hide_name and not p.leaderboard_opt_out;

create or replace function private.trg_sync_hide_from_prefs()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  update public.profiles set leaderboard_opt_out = new.hide_name where id = new.user_id and leaderboard_opt_out is distinct from new.hide_name;
  return new;
end $$;
create trigger learner_prefs_sync_hide after insert or update of hide_name on public.learner_prefs
  for each row execute function private.trg_sync_hide_from_prefs();

create or replace function private.trg_sync_hide_from_profile()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  insert into public.learner_prefs (user_id, hide_name) values (new.id, new.leaderboard_opt_out)
  on conflict (user_id) do update set hide_name = excluded.hide_name, updated_at = now()
  where public.learner_prefs.hide_name is distinct from excluded.hide_name;
  return new;
end $$;
create trigger profiles_sync_hide after update of leaderboard_opt_out on public.profiles
  for each row when (new.leaderboard_opt_out is distinct from old.leaderboard_opt_out) execute function private.trg_sync_hide_from_profile();

-- 5. Class rankings: 'week' (from Monday 00:00 Ghana time) or 'all'.
create or replace function public.class_rankings(p_class uuid, p_period text default 'week')
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_uid uuid := auth.uid(); v_manager boolean; v_start date := date_trunc('week', private.accra_today())::date; v_week boolean := coalesce(p_period, 'week') <> 'all';
begin
  if not private.feature_enabled('xp_rankings') then raise exception 'Rankings are not available yet' using errcode = '42501'; end if;
  v_manager := private.can_manage_class(p_class);
  if not (v_manager or private.is_class_student(p_class)) then raise exception 'Not allowed' using errcode = '42501'; end if;
  return (
    with learners as (
      select e.user_id from public.class_enrolments e
       where e.class_id = p_class and e.status = 'active' and private.learner_only(e.user_id)),
    pts as (
      select l.user_id,
             case when v_week then coalesce((select sum(x.points) from public.xp_events x
                                              where x.user_id = l.user_id and x.created_at >= (v_start::timestamp at time zone 'Africa/Accra')), 0)
                  else coalesce((select up.xp from public.user_progress up where up.user_id = l.user_id), 0) end::integer as xp
        from learners l),
    ranked as (
      select p.user_id, p.xp, rank() over (order by p.xp desc) as rnk, row_number() over (order by p.xp desc, pr.full_name) as rn,
             coalesce(lp.hide_name, false) as hidden, pr.full_name
        from pts p left join public.learner_prefs lp on lp.user_id = p.user_id left join public.profiles pr on pr.id = p.user_id
       where p.xp > 0)
    select jsonb_build_object('period', case when v_week then 'week' else 'all' end,
      'week_start', v_start, 'resets_at', ((v_start + 7)::timestamp at time zone 'Africa/Accra'),
      'players', (select count(*) from ranked), 'manager', v_manager,
      'top', coalesce((select jsonb_agg(jsonb_build_object('rank', r.rnk, 'xp', r.xp, 'me', r.user_id = v_uid,
            'name', case when r.user_id = v_uid then private.short_name(r.full_name) || ' (you)'
                         when r.hidden and not v_manager then 'Hidden name'
                         else private.short_name(r.full_name) end,
            'hidden', r.hidden) order by r.rn) from ranked r where v_manager or r.rn <= 10), '[]'::jsonb),
      'me', (select jsonb_build_object('rank', r.rnk, 'xp', r.xp) from ranked r where r.user_id = v_uid),
      'hide_name', coalesce((select lp.hide_name from public.learner_prefs lp where lp.user_id = v_uid), false))
  );
end $$;

revoke execute on function private.learner_only(uuid), private.xp_on(), private.award_xp(uuid, text, uuid) from public, anon, authenticated;
revoke execute on function public.class_rankings(uuid, text) from public, anon;
grant execute on function public.class_rankings(uuid, text) to authenticated;

-- 6. The existing nightly cleanup also removes XP rows older than 35 days (no new schedule).
do $$ begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('pje-usage-cleanup', '17 2 * * *', 'select private.cleanup_usage_counters(); select private.purge_course_bin(); select private.cleanup_email(); delete from private.push_held where created_at < now() - interval ''2 days''; delete from public.xp_events where created_at < now() - interval ''35 days''');
  end if;
exception when others then raise notice 'xp cleanup not scheduled: %', sqlerrm;
end $$;
