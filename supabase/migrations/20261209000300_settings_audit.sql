-- Audit log for Platform console changes: every change to a platform setting (feature switches, limits, pricing,
-- system settings) records who made it, when, and the old and new value. Written by a trigger, so it covers the
-- console, the API and SQL alike. Changes made without a signed-in user (migrations, scheduled jobs) are logged as "system".
-- Large values (over 2,000 characters) are not copied into the log; the entry says the value changed and gives its size.

create or replace function private.audit_platform_setting()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := auth.uid();
  v_old jsonb := case when tg_op in ('UPDATE', 'DELETE') then old.value end;
  v_new jsonb := case when tg_op in ('INSERT', 'UPDATE') then new.value end;
  v_key text := coalesce(new.key, old.key);
  v_name text;
  v_details jsonb;
  fit constant int := 2000;
begin
  if tg_op = 'UPDATE' and v_old is not distinct from v_new then return new; end if;
  select coalesce(nullif(p.display_name, ''), p.full_name) into v_name from public.profiles p where p.id = v_actor;
  v_details := jsonb_build_object(
    'key', v_key,
    'actor_name', coalesce(v_name, case when v_actor is null then 'system' end),
    'old', case when v_old is null or length(v_old::text) <= fit then v_old else to_jsonb('(large value, ' || length(v_old::text) || ' characters)') end,
    'new', case when v_new is null or length(v_new::text) <= fit then v_new else to_jsonb('(large value, ' || length(v_new::text) || ' characters)') end);
  insert into public.audit_logs (actor_id, action, entity_type, entity_id, details)
  values (v_actor,
          case tg_op when 'INSERT' then 'setting.created' when 'DELETE' then 'setting.deleted'
                     else case when v_key like 'features.%' then 'switch.changed' else 'setting.changed' end end,
          'platform_setting', v_key, v_details);
  return coalesce(new, old);
end $$;

drop trigger if exists platform_settings_audit on public.platform_settings;
create trigger platform_settings_audit after insert or update or delete on public.platform_settings
  for each row execute function private.audit_platform_setting();
