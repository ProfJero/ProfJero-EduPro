-- 2.1 deliverability: emails that read like normal mail, and a slow start for the new Gmail account.
--  * Wording: greeting with the first name, one sentence, one "Open challenge" button; the only other link is
--    unsubscribe; no images. Plain subject built from the course subject ("Today's Computing challenge is open").
--  * Warm-up: today's cap = least(platform_day, start_day x 2^(full step_days periods since the first email was
--    sent from this database)). Defaults 50 -> 100 -> 200 -> 400 a week apart. start_day 0 = no warm-up.
--    The first send date is recorded automatically (private.app_config email_warmup_from).
-- Stored settings and switches are not touched.

-- 1. Two new editable email limits, added to whatever the current defaults are (nothing else changes).
do $do$
declare d jsonb := private.limit_defaults();
begin
  d := jsonb_set(d, '{email}', (d -> 'email') || '{"start_day": 50, "step_days": 7}'::jsonb);
  execute format($f$create or replace function private.limit_defaults()
    returns jsonb language sql immutable set search_path = '' as $b$ select %L::jsonb $b$$f$, d::text);
end $do$;

-- 2. The first send date (staging has already sent some; production has not).
insert into private.app_config (key, value)
select 'email_warmup_from', min(day)::text from private.email_outbox where status = 'sent' having min(day) is not null
on conflict (key) do nothing;

create or replace function private.email_day_cap()
returns integer language plpgsql stable security definer set search_path = '' as $$
declare v_full integer := coalesce(private.limit_value('email', 'platform_day'), 400)::integer;
        v_start integer := coalesce(private.limit_value('email', 'start_day'), 50)::integer;
        v_step integer := greatest(1, coalesce(private.limit_value('email', 'step_days'), 7)::integer);
        v_from date := nullif(private.config('email_warmup_from'), '')::date; v_periods integer;
begin
  if v_start <= 0 or v_start >= v_full then return v_full; end if;
  if v_from is null then return v_start; end if;
  v_periods := greatest(0, (private.accra_today() - v_from) / v_step);
  if v_periods >= 20 then return v_full; end if;
  return least(v_full, v_start * (2 ^ v_periods)::integer);
end $$;

-- 3. A subject name fit for an email subject: letters, digits, spaces and simple punctuation; no shouting.
create or replace function private.email_subject_name(p text)
returns text language sql immutable set search_path = '' as $$
  select case when s = '' then null when s = upper(s) and char_length(s) > 4 then initcap(lower(s)) else s end
    from (select left(btrim(regexp_replace(regexp_replace(coalesce(p, ''), '[^[:alnum:] &,.''()/-]', '', 'g'), '\s+', ' ', 'g')), 40) s) x;
$$;

-- 4. The messages.
create or replace function private.email_message(p_row private.email_outbox)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_email text; v_name text; v_app text := private.app_url(); v_unsub text; v_url text; v_subject text; v_line text;
        v_n integer := 0; v_one record; v_subjects text[] := '{}'; v_close timestamptz;
        v_btn constant text := 'display:inline-block;padding:12px 20px;background:#1d4ed8;color:#ffffff;border-radius:6px;text-decoration:none;font-weight:600';
        v_foot text;
begin
  select u.email, split_part(btrim(coalesce(p.full_name, '')), ' ', 1) into v_email, v_name
    from auth.users u left join public.profiles p on p.id = u.id where u.id = p_row.user_id;
  if v_email is null then return null; end if;
  v_name := coalesce(nullif(private.email_subject_name(v_name), ''), 'there');
  v_unsub := v_app || '/email/unsubscribe?t=' || private.unsubscribe_token(p_row.user_id);
  if p_row.kind = 'confirm' then
    v_url := v_app || '/email/confirm?t=' || p_row.token;
    v_foot := 'If you did not ask for this, you can ignore this email and we will not send you any more.';
    return jsonb_build_object('id', p_row.id, 'to', v_email, 'unsubscribe_url', v_unsub,
      'subject', 'Please confirm your daily challenge emails',
      'text', format(E'Hi %s,\n\nYou asked ProfJero EduPro to email you when your class''s daily challenge opens. Please confirm by opening this link:\n\n%s\n\n%s\n\nProfJero EduPro\n\nTo stop these emails: %s\n', v_name, v_url, v_foot, v_unsub),
      'html', format('<p>Hi %s,</p><p>You asked ProfJero EduPro to email you when your class''s daily challenge opens. Please confirm with the button below.</p>'
        || '<p><a href="%s" style="%s">Confirm emails</a></p><p>%s</p><p>ProfJero EduPro</p>'
        || '<p style="color:#6b7280;font-size:12px">To stop these emails, <a href="%s" style="color:#6b7280">unsubscribe</a>.</p>',
        private.html_escape(v_name), private.html_escape(v_url), v_btn, v_foot, private.html_escape(v_unsub)));
  end if;
  for v_one in select c.id, c.closes_at, cardinality(c.question_ids) as n, private.email_subject_name(co.subject) as subj
             from public.daily_challenges c
             join public.class_enrolments e on e.class_id = c.class_id and e.user_id = p_row.user_id and e.status = 'active'
             left join public.question_banks b on b.id = c.bank_id
             left join public.courses co on co.id = b.course_id
            where c.day = p_row.day and not coalesce((select s.emails_off from public.class_challenge_settings s where s.class_id = c.class_id), false)
            order by c.opens_at loop
    v_n := v_n + 1;
    if v_one.subj is not null and not v_one.subj = any(v_subjects) then v_subjects := v_subjects || v_one.subj; end if;
    v_close := greatest(coalesce(v_close, v_one.closes_at), v_one.closes_at);
    if v_n = 1 then
      v_url := v_app || '/learn/challenges/' || v_one.id;
      v_line := format('Your %sdaily challenge is open until %s today: %s short practice questions that do not count towards your grades.',
        coalesce(v_one.subj || ' ', ''), to_char(v_one.closes_at at time zone 'Africa/Accra', 'HH24:MI'), v_one.n);
      v_subject := format('Today''s %schallenge is open', coalesce(v_one.subj || ' ', ''));
    end if;
  end loop;
  if v_n = 0 then return null; end if;
  if v_n > 1 then
    v_url := v_app || '/dashboard';
    v_line := format('You have %s daily challenges open today%s, until %s. They are practice and do not count towards your grades.', v_n,
      case when cardinality(v_subjects) > 0 then ' (' || array_to_string(v_subjects, ', ') || ')' else '' end,
      to_char(v_close at time zone 'Africa/Accra', 'HH24:MI'));
    v_subject := format('Today''s %s challenges are open', v_n);
  end if;
  return jsonb_build_object('id', p_row.id, 'to', v_email, 'unsubscribe_url', v_unsub, 'subject', v_subject,
    'text', format(E'Hi %s,\n\n%s\n\nOpen challenge: %s\n\nProfJero EduPro\n\nYou get this email because you turned on challenge emails. To stop them: %s\n', v_name, v_line, v_url, v_unsub),
    'html', format('<p>Hi %s,</p><p>%s</p><p><a href="%s" style="%s">Open challenge</a></p><p>ProfJero EduPro</p>'
      || '<p style="color:#6b7280;font-size:12px">You get this email because you turned on challenge emails. To stop them, <a href="%s" style="color:#6b7280">unsubscribe</a>.</p>',
      private.html_escape(v_name), private.html_escape(v_line), private.html_escape(v_url), v_btn, private.html_escape(v_unsub)));
end $$;

-- 5. The daily cap now follows the warm-up (copied from 20261210000100; only the cap changes).
create or replace function private.email_flush(p_max integer default 25)
returns integer language plpgsql security definer set search_path = '' as $$
declare v_url text := private.config('api_url'); v_secret text := private.config('worker_secret');
        v_room integer; v_msgs jsonb := '[]'::jsonb; v_m jsonb; r private.email_outbox;
begin
  if v_url is null or v_secret is null or not private.email_ready() then return 0; end if;
  -- rows stuck in "sending" for 10 minutes go back to the queue (at most 3 tries)
  update private.email_outbox set status = case when attempts >= 3 then 'failed' else 'queued' end, error = coalesce(error, 'No reply from the worker')
   where status = 'sending' and claimed_at < now() - interval '10 minutes';
  v_room := least(coalesce(p_max, 25), 25, greatest(0, private.email_day_cap() - private.email_sent_today()));
  if v_room <= 0 then return 0; end if;
  for r in select * from private.email_outbox o
            where o.status = 'queued' and o.day = private.accra_today()
            order by (o.kind = 'confirm') desc, o.id limit v_room for update skip locked loop
    v_m := private.email_message(r);
    if v_m is null then
      delete from private.email_outbox where id = r.id; -- nothing to say (address gone, or the class turned emails off)
    else
      update private.email_outbox set status = 'sending', attempts = attempts + 1, claimed_at = now() where id = r.id;
      v_msgs := v_msgs || v_m;
    end if;
  end loop;
  if jsonb_array_length(v_msgs) = 0 then return 0; end if;
  perform net.http_post(url := v_url || '/api/email/send', body := jsonb_build_object('messages', v_msgs),
    headers := jsonb_build_object('content-type', 'application/json', 'x-worker-secret', v_secret), timeout_milliseconds := 60000);
  return jsonb_array_length(v_msgs);
end $$;

create or replace function private.challenge_tick()
returns integer language plpgsql security definer set search_path = '' as $$
declare c record; v_room integer; n integer := 0;
begin
  if not private.feature_enabled('daily_challenges') then return 0; end if;
  -- 1. In-app (and push) notification for every student when a challenge opens.
  for c in select d.* from public.daily_challenges d
            where d.notified_at is null and d.opens_at <= now() and d.closes_at > now() for update skip locked loop
    perform private.notify(e.user_id, 'daily_challenge', 'Today''s challenge is open', c.title || ' · ' || cardinality(c.question_ids) || ' questions, practice only', '/learn/challenges/' || c.id, jsonb_build_object('challenge_id', c.id))
      from public.class_enrolments e where e.class_id = c.class_id and e.status = 'active';
    update public.daily_challenges set notified_at = now() where id = c.id;
    n := n + 1;
  end loop;
  if not private.email_ready() then return n; end if;
  -- 2. Queue today's challenge emails for confirmed learners (opening within 10 minutes, or already open),
  --    up to the room left under today's cap; least recently emailed first.
  v_room := greatest(0, private.email_day_cap() - private.email_sent_today()
            - (select count(*)::integer from private.email_outbox where day = private.accra_today() and status = 'queued'));
  if v_room > 0 then
    insert into private.email_outbox (user_id, kind, day)
    select p.user_id, 'challenge', private.accra_today()
      from public.learner_prefs p
     where p.challenge_email = 'on'
       and exists (select 1 from public.daily_challenges d
                     join public.class_enrolments e on e.class_id = d.class_id and e.user_id = p.user_id and e.status = 'active'
                    where d.day = private.accra_today() and d.opens_at <= now() + interval '10 minutes' and d.closes_at > now() + interval '1 hour'
                      and not coalesce((select s.emails_off from public.class_challenge_settings s where s.class_id = d.class_id), false))
       and not exists (select 1 from private.email_outbox o where o.user_id = p.user_id and o.kind = 'challenge' and o.day = private.accra_today())
     order by p.last_emailed_at nulls first, p.email_confirmed_at
     limit v_room
    on conflict do nothing;
  end if;
  -- 3. One batch of up to 25 per run (about 300 an hour), within the cap.
  perform private.email_flush(25);
  return n;
end $$;

create or replace function public.email_overview()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.require_admin();
  return jsonb_build_object('ready', private.email_ready(), 'cap', private.email_day_cap(), 'full_cap', coalesce(private.limit_value('email', 'platform_day'), 400)::integer,
    'warmup_from', private.config('email_warmup_from'), 'start_day', coalesce(private.limit_value('email', 'start_day'), 50)::integer,
    'step_days', coalesce(private.limit_value('email', 'step_days'), 7)::integer,
    'sent_today', (select count(*) from private.email_outbox where day = private.accra_today() and status = 'sent'),
    'queued', (select count(*) from private.email_outbox where day = private.accra_today() and status in ('queued', 'sending')),
    'failed_today', (select count(*) from private.email_outbox where day = private.accra_today() and status = 'failed'),
    'last_error', (select error from private.email_outbox where error is not null order by id desc limit 1),
    'opted_in', (select count(*) from public.learner_prefs where challenge_email = 'on'),
    'pending', (select count(*) from public.learner_prefs where challenge_email = 'pending'),
    'configured', private.config('api_url') is not null and private.config('worker_secret') is not null);
end $$;

-- 6. Record the first send date the first time Gmail accepts an email.
create or replace function public.email_report(p_secret text, p_results jsonb)
returns integer language plpgsql security definer set search_path = '' as $$
declare r jsonb; n integer := 0;
begin
  if not private.worker_secret_ok(p_secret) then raise exception 'Forbidden' using errcode = '42501'; end if;
  for r in select * from jsonb_array_elements(coalesce(p_results, '[]'::jsonb)) loop
    if (r ->> 'ok')::boolean then
      update private.email_outbox set status = 'sent', sent_at = now(), error = null, token = null where id = (r ->> 'id')::bigint and status = 'sending';
      insert into private.app_config (key, value) values ('email_warmup_from', private.accra_today()::text) on conflict (key) do nothing;
      update public.learner_prefs p set last_emailed_at = now() from private.email_outbox o
       where o.id = (r ->> 'id')::bigint and o.kind = 'challenge' and p.user_id = o.user_id;
    else
      update private.email_outbox set status = case when attempts >= 3 then 'failed' else 'queued' end, error = left(r ->> 'error', 300)
       where id = (r ->> 'id')::bigint and status = 'sending';
    end if;
    n := n + 1;
  end loop;
  return n;
end $$;

revoke execute on function private.email_day_cap(), private.email_subject_name(text), private.email_message(private.email_outbox),
  private.email_flush(integer), private.challenge_tick() from public, anon, authenticated;
