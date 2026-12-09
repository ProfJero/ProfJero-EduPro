-- Phase 1.3 · Video lessons from links, behind features.video_lessons (off by default).
-- * A video block can hold a YouTube video ID (+ optional start/stop seconds) or a Google Drive file ID:
--   {source: 'youtube', id, start?, end?} or {source: 'drive', id}. Only the ID is stored.
-- * Vimeo links keep their URL as before. Uploaded videos already in lessons keep playing.
-- * While the switch is on, no new video file can be linked: a video URL must be Vimeo or one of our existing
--   Cloudinary uploads (uploading video files is refused by the upload worker while the switch is on).

insert into public.platform_settings (key, value, is_public, description)
values ('features.video_lessons', 'false'::jsonb, true, 'Phase 1.3 · Video lessons from YouTube or Google Drive links: the player loads only when the student taps; video file uploads are switched off')
on conflict (key) do nothing;

create or replace function private.guard_video_block()
returns trigger language plpgsql security definer set search_path = '' as $$
declare c jsonb := new.content; src text := c ->> 'source'; vid text := c ->> 'id'; url text := coalesce(c ->> 'url', '');
  s jsonb := c -> 'start'; e jsonb := c -> 'end';
begin
  if new.type <> 'video' then return new; end if;
  if src is not null and src not in ('youtube', 'drive', 'vimeo', 'file') then
    raise exception 'Unknown video source' using errcode = '22023';
  end if;
  if src = 'youtube' then
    if vid is null or vid !~ '^[A-Za-z0-9_-]{11}$' then raise exception 'That YouTube video ID is not valid' using errcode = '22023'; end if;
    if s is not null and (jsonb_typeof(s) <> 'number' or (s #>> '{}')::numeric not between 0 and 86400 or (s #>> '{}')::numeric <> floor((s #>> '{}')::numeric)) then
      raise exception 'Start time must be between 0:00 and 24:00:00' using errcode = '22023';
    end if;
    if e is not null and (jsonb_typeof(e) <> 'number' or (e #>> '{}')::numeric not between 1 and 86400 or (e #>> '{}')::numeric <> floor((e #>> '{}')::numeric)) then
      raise exception 'Stop time must be between 0:01 and 24:00:00' using errcode = '22023';
    end if;
    if s is not null and e is not null and (e #>> '{}')::numeric <= (s #>> '{}')::numeric then
      raise exception 'The stop time must be after the start time' using errcode = '22023';
    end if;
    new.content := c - 'url';
  elsif src = 'drive' then
    if vid is null or vid !~ '^[A-Za-z0-9_-]{20,100}$' then raise exception 'That Google Drive file ID is not valid' using errcode = '22023'; end if;
    new.content := c - 'url' - 'start' - 'end'; -- start and stop times apply to YouTube only
  else
    new.content := c - 'id' - 'start' - 'end';
    if url <> '' and private.feature_enabled('video_lessons')
       and url !~ '^https://(www\.|player\.)?vimeo\.com/'
       and url !~ '^https://res\.cloudinary\.com/[^/]+/video/upload/(.*/)?profjero-edu/' then
      raise exception 'Videos come from a YouTube, Google Drive or Vimeo link' using errcode = '22023';
    end if;
  end if;
  return new;
end $$;
drop trigger if exists lesson_blocks_video on public.lesson_blocks;
create trigger lesson_blocks_video before insert or update on public.lesson_blocks
  for each row execute function private.guard_video_block();
