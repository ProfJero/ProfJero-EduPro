-- 2.1 fix: 20261210000100 redefined private.limit_defaults() from an old copy and dropped the limits
-- added since (question_import, live_monitor, integrity_alerts, summary_notes). This restores the full
-- list; the only change from before 2.1 is the default email cap of 400 a day (email stays off by default).
-- Stored settings are not touched.
create or replace function private.limit_defaults()
returns jsonb language sql immutable set search_path = '' as $$
  select '{
    "ai":           {"enabled": true,  "per_user_day": 20, "teacher_per_day": 40, "platform_day": 1500, "max_message_chars": 4000, "max_output_tokens": 8000},
    "uploads":      {"enabled": true,  "per_user_day": 20, "avatar_mb": 2, "course_media_mb": 50, "submission_mb": 10},
    "code_runner":  {"enabled": true,  "per_user_day": 60},
    "push":         {"enabled": true,  "per_user_day": 40},
    "email":        {"enabled": false, "platform_day": 400},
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
