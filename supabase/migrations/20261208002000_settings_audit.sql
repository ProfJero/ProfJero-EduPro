-- Settings audit trail: every change to a value in public.platform_settings (feature switches
-- `features.*`, usage limits `limits.*`, `integrity.defaults` and every other console setting)
-- writes one row to public.audit_logs with who changed it, when, and the old and new value.
--
-- * AFTER trigger, so it records the value as stored (after the BEFORE triggers that clean
--   limits, feature switches and integrity defaults).
-- * Only when the value really changes: an upsert of the same value, or a change to the
--   description alone, writes nothing.
-- * Changes made without a signed-in user (migrations, SQL editor, service role) are recorded
--   with actor_id null and details.by = 'system', plus details.via (e.g. 'postgres', 'service_role').
-- * The admin's name is copied into details.by_name so the Audit page can show it without
--   another request.
-- * Rows have no school, so only platform admins can read them (policy audit_select).
-- * Values bigger than 2,000 characters (e.g. long release notes) are not copied; the row
--   records their size instead, to keep the database small.
-- No new table, no new request from the browser. Setting changes are rare (a few a week).

create or replace function private.audit_setting_value(p_value jsonb)
returns jsonb language sql immutable set search_path = '' as $$
  select case
    when p_value is null then null
    when length(p_value::text) <= 2000 then p_value
    else jsonb_build_object('too_large_to_log', true, 'chars', length(p_value::text))
  end;
$$;
revoke execute on function private.audit_setting_value(jsonb) from public, anon, authenticated;

create or replace function private.audit_setting_change()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := (select auth.uid());
  v_key text := coalesce(new.key, old.key);
  v_old jsonb := case when tg_op = 'INSERT' then null else old.value end;
  v_new jsonb := case when tg_op = 'DELETE' then null else new.value end;
  v_who jsonb;
begin
  if tg_op = 'UPDATE' and old.value is not distinct from new.value then
    return null;
  end if;

  if v_uid is null then
    v_who := jsonb_build_object('by', 'system', 'via', coalesce((select auth.role()), session_user::text));
  else
    v_who := jsonb_build_object('by', 'user', 'by_name',
      (select left(coalesce(nullif(btrim(p.display_name), ''), nullif(btrim(p.full_name), ''), ''), 120)
         from public.profiles p where p.id = v_uid));
  end if;

  perform private.audit(
    'setting.change', 'platform_setting', v_key,
    jsonb_build_object('op', lower(tg_op),
                       'from', private.audit_setting_value(v_old),
                       'to', private.audit_setting_value(v_new)) || v_who,
    null);
  return null;
end $$;
revoke execute on function private.audit_setting_change() from public, anon, authenticated;

drop trigger if exists platform_settings_audit on public.platform_settings;
create trigger platform_settings_audit after insert or update or delete on public.platform_settings
  for each row execute function private.audit_setting_change();
