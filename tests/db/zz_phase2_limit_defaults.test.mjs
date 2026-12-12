// Guard: every limit that has ever existed keeps its defaults (a later migration must not drop one).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
const DB_URL = process.env.DB_URL ?? 'postgresql://postgres:postgres@127.0.0.1:54322/postgres';
test('limit defaults include every feature, and email defaults to off, 400 a day after a 50-a-day warm-up', async () => {
  const db = new pg.Client({ connectionString: DB_URL }); await db.connect();
  const d = (await db.query('select private.limit_defaults() d')).rows[0].d;
  for (const k of ['ai', 'uploads', 'code_runner', 'push', 'email', 'messages', 'discussions', 'presence', 'error_reports', 'question_import', 'live_monitor', 'integrity_alerts', 'summary_notes', 'timetable', 'quiet_hours', 'xp', 'revision']) assert.ok(d[k], `missing ${k}`);
  assert.deepEqual(d.email, { enabled: false, platform_day: 400, start_day: 50, step_days: 7 });
  const stored = (await db.query(`select key from public.platform_settings where key like 'limits.%'`)).rows.map((r) => r.key.slice(7));
  for (const k of stored) assert.ok(d[k], `stored limit ${k} has no defaults`);
  await db.end();
});
