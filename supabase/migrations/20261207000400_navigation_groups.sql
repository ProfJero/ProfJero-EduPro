-- Phase 0.6 · Navigation fixes: teachers decide whether learners may join groups themselves
-- and the largest group size; learners hear when "after closing" results become visible.

alter table public.school_classes
  add column if not exists groups_self_join boolean not null default true,
  add column if not exists group_max_size integer not null default 8 check (group_max_size between 2 and 100);

create or replace function public.join_study_group(p_group uuid, p_user uuid default null)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := private.require_user();
  v_target uuid := coalesce(p_user, v_uid);
  v_g public.study_groups;
  v_c public.school_classes;
  v_count integer;
  v_manager boolean;
begin
  select * into v_g from public.study_groups where id = p_group;
  if not found or not private.in_scope(v_g.class_id, v_g.course_id) then raise exception 'Group not found' using errcode = 'P0002'; end if;
  v_manager := private.can_manage_group(p_group);
  if v_target <> v_uid and not v_manager then raise exception 'Not allowed' using errcode = '42501'; end if;
  if v_g.class_id is not null then select * into v_c from public.school_classes where id = v_g.class_id; end if;
  if v_target = v_uid and not v_manager then
    if v_c.id is not null and not v_c.groups_self_join then
      raise exception 'Your teacher places learners in groups for this class.' using errcode = '42501';
    end if;
    if v_g.visibility = 'invite' then raise exception 'This group is invite-only' using errcode = '42501'; end if;
  end if;
  select count(*) into v_count from public.study_group_members where group_id = p_group;
  if v_count >= least(v_g.max_members, coalesce(v_c.group_max_size, v_g.max_members)) and not (v_manager and v_target <> v_uid) then
    raise exception 'This group is full' using errcode = 'P0001';
  end if;
  insert into public.study_group_members (group_id, user_id) values (p_group, v_target) on conflict do nothing;
end $$;

-- Learner-created class groups respect the teacher's settings.
create or replace function private.guard_group_settings()
returns trigger language plpgsql security definer set search_path = '' as $$
declare v_c public.school_classes;
begin
  if new.class_id is null or (select auth.uid()) is null or private.manages_scope(new.class_id, null) then return new; end if;
  select * into v_c from public.school_classes where id = new.class_id;
  if not v_c.groups_self_join then raise exception 'Your teacher creates the groups for this class.' using errcode = '42501'; end if;
  new.max_members := least(new.max_members, v_c.group_max_size);
  return new;
end $$;
drop trigger if exists study_groups_settings on public.study_groups;
create trigger study_groups_settings before insert or update of max_members on public.study_groups for each row execute function private.guard_group_settings();

-- "After closing" results: tell each learner once when they become visible (hourly job).
create or replace function private.notify_closed_results()
returns integer language plpgsql security definer set search_path = '' as $$
declare v_n integer;
begin
  insert into public.notifications (user_id, type, title, body, link, data)
  select distinct on (t.user_id, a.id) t.user_id, 'results_released', 'Results released: ' || left(a.title, 100), 'Tap to see your score and feedback.',
    '/learn/assessments/attempt/' || t.id, jsonb_build_object('assessment_id', a.id)
  from public.assessments a
  join public.assessment_attempts t on t.assessment_id = a.id and t.status <> 'in_progress'
  where a.results_visibility = 'after_close' and not a.results_released
    and a.closes_at between now() - interval '3 days' and now()
    and not exists (select 1 from public.notifications n where n.user_id = t.user_id and n.type = 'results_released'
                    and (n.data ->> 'assessment_id' = a.id::text or n.link like '%/attempt/' || t.id::text))
  order by t.user_id, a.id, t.submitted_at desc nulls last;
  get diagnostics v_n = row_count;
  return v_n;
end $$;
revoke execute on function private.notify_closed_results() from public, anon, authenticated;
do $$ begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.unschedule(jobid) from cron.job where jobname = 'pje-closed-results';
    perform cron.schedule('pje-closed-results', '11 * * * *', 'select private.notify_closed_results()');
  end if;
exception when others then raise notice 'results job not scheduled: %', sqlerrm;
end $$;
