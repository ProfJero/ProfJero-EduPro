-- Phase 1 feature flags: `features.<name>` in platform_settings, on/off only, off by default,
-- switched by platform admins in the console (Usage limits & switches → New features).
-- Public, because the app reads them to decide what to show (they are not secrets).

create or replace function private.guard_feature_flag()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.key not like 'features.%' then return new; end if;
  if new.key !~ '^features\.[a-z][a-z0-9_]{1,40}$' then raise exception 'Invalid feature name %', new.key using errcode = '22023'; end if;
  if jsonb_typeof(new.value) <> 'boolean' then raise exception 'A feature switch must be on or off' using errcode = '22023'; end if;
  new.is_public := true;
  return new;
end $$;
drop trigger if exists platform_settings_features on public.platform_settings;
create trigger platform_settings_features before insert or update on public.platform_settings for each row execute function private.guard_feature_flag();

-- 1.5 Computing simulators (front end only).
insert into public.platform_settings (key, value, is_public, description)
values ('features.computing_sims', 'false'::jsonb, true, 'Phase 1.5 · Computing Lab: logic gates, Fetch–Decode–Execute–Store cycle, number converter')
on conflict (key) do nothing;

create or replace function private.feature_enabled(p_name text)
returns boolean language sql stable security definer set search_path = '' as $$
  select coalesce((select s.value = 'true'::jsonb from public.platform_settings s where s.key = 'features.' || p_name), false);
$$;
revoke execute on function private.feature_enabled(text) from public, anon;
grant execute on function private.feature_enabled(text) to authenticated;
