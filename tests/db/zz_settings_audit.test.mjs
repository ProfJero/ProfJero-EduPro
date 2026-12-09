// Platform console changes are recorded in the audit log with who, when, old and new value. Only admins can change
// settings or read the audit log; teachers and learners can do neither, and nobody can edit or delete an entry.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createClient } from '@supabase/supabase-js';
import pg from 'pg';

const URL = process.env.SUPABASE_URL ?? 'http://127.0.0.1:54321';
const ANON = process.env.SUPABASE_ANON_KEY;
const DB_URL = process.env.DB_URL ?? 'postgresql://postgres:postgres@127.0.0.1:54322/postgres';
const mk = () => createClient(URL, ANON, { auth: { persistSession: false, autoRefreshToken: false } });
async function as(email) { const c = mk(); const { error } = await c.auth.signInWithPassword({ email, password: 'DevPassw0rd!' }); if (error) throw error; return c; }
const ok = (r, m) => { assert.ifError(r.error, m); return r.data; };
const KEY = 'features.summary_notes';
let db, admin, teacher, learner;

before(async () => {
  db = new pg.Client({ connectionString: DB_URL }); await db.connect();
  [admin, teacher, learner] = await Promise.all(['owner@profjero.test', 'teacher@profjero.test', 'learner@profjero.test'].map(as));
});
after(async () => {
  await db.query(`update public.platform_settings set value = 'false' where key = $1`, [KEY]);
  await db.end();
});
const entries = async () => (await db.query(`select actor_id, action, details from public.audit_logs where entity_type = 'platform_setting' and entity_id = $1 order by id`, [KEY])).rows;

test('an admin switching a feature on and off is logged with name, old and new value', async () => {
  await db.query(`update public.platform_settings set value = 'false' where key = $1`, [KEY]);
  const before = (await entries()).length;
  ok(await admin.from('platform_settings').update({ value: true }).eq('key', KEY));
  ok(await admin.from('platform_settings').update({ value: true }).eq('key', KEY)); // no change: not logged
  ok(await admin.from('platform_settings').update({ value: false }).eq('key', KEY));
  const log = (await entries()).slice(before);
  assert.equal(log.length, 2);
  assert.equal(log[0].action, 'switch.changed');
  assert.equal(log[0].actor_id, '00000000-0000-4000-a000-000000000001');
  assert.deepEqual({ old: log[0].details.old, new: log[0].details.new }, { old: false, new: true });
  assert.equal(log[0].details.actor_name, 'Platform Owner');
  assert.deepEqual({ old: log[1].details.old, new: log[1].details.new }, { old: true, new: false });
});

test('a change without a signed-in user is logged as system; large values are summarised', async () => {
  await db.query(`update public.platform_settings set value = 'true' where key = $1`, [KEY]);
  const last = (await entries()).at(-1);
  assert.equal(last.actor_id, null); assert.equal(last.details.actor_name, 'system');
  await db.query(`insert into public.platform_settings (key, value) values ('test.big', $1) on conflict (key) do update set value = excluded.value`, [JSON.stringify({ x: 'y'.repeat(3000) })]);
  const big = (await db.query(`select action, details from public.audit_logs where entity_id = 'test.big' order by id desc limit 1`)).rows[0];
  assert.match(big.details.new, /large value, \d+ characters/);
  await db.query(`delete from public.platform_settings where key = 'test.big'`);
});

test('teachers and learners cannot change settings or read the log; nobody edits an entry', async () => {
  const n = (await entries()).length;
  await teacher.from('platform_settings').update({ value: false }).eq('key', KEY);
  await learner.from('platform_settings').update({ value: false }).eq('key', KEY);
  assert.equal((await entries()).length, n, 'nothing changed, nothing logged');
  for (const c of [teacher, learner]) {
    const r = await c.from('audit_logs').select('id').eq('entity_type', 'platform_setting');
    assert.equal((r.data ?? []).length, 0);
  }
  const seen = ok(await admin.from('audit_logs').select('id, details').eq('entity_type', 'platform_setting').eq('entity_id', KEY));
  assert.ok(seen.length >= 2, 'admin reads the log');
  await admin.from('audit_logs').update({ action: 'x' }).eq('id', seen[0].id);
  await admin.from('audit_logs').delete().eq('id', seen[0].id);
  const still = (await db.query(`select action from public.audit_logs where id = $1`, [seen[0].id])).rows[0];
  assert.ok(still && still.action !== 'x', 'entries cannot be edited or deleted');
});
