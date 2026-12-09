// Settings audit trail: every change to a value in platform_settings writes one audit_logs row
// (who, when, from, to). No-op saves write nothing. Learners, teachers and school admins still
// cannot change settings or read these audit rows.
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

const OWNER = '00000000-0000-4000-a000-000000000001';
const KEY = 'features.computing_sims';
const LIMIT = 'limits.discussions';
let db, admin, teacher, learner, schoolAdmin, base, ownerName;

const rowsFor = async (key) => (await db.query(
  `select actor_id, action, entity_type, entity_id, school_id, details from public.audit_logs
   where id > $1 and entity_id = $2 order by id`, [base, key])).rows;
const valueOf = async (key) => (await db.query(`select value from public.platform_settings where key = $1`, [key])).rows[0]?.value;

before(async () => {
  db = new pg.Client({ connectionString: DB_URL }); await db.connect();
  await db.query(`update public.platform_settings set value = 'false' where key = $1`, [KEY]);
  await db.query(`update public.platform_settings set value = '{}' where key = $1`, [LIMIT]);
  base = (await db.query(`select coalesce(max(id), 0) as m from public.audit_logs`)).rows[0].m;
  ownerName = (await db.query(`select coalesce(nullif(btrim(display_name), ''), full_name) as n from public.profiles where id = $1`, [OWNER])).rows[0].n;
  [admin, teacher, learner, schoolAdmin] = await Promise.all(
    ['owner@profjero.test', 'teacher@profjero.test', 'learner@profjero.test', 'schooladmin@profjero.test'].map(as));
});
after(async () => {
  await db.query(`update public.platform_settings set value = 'false' where key = $1`, [KEY]);
  await db.query(`update public.platform_settings set value = '{}' where key = $1`, [LIMIT]);
  await db.end();
});

test('an admin switching a feature on writes one audit row with the actor, from and to', async () => {
  ok(await admin.from('platform_settings').update({ value: true }).eq('key', KEY));
  const rows = await rowsFor(KEY);
  assert.equal(rows.length, 1);
  const [r] = rows;
  assert.equal(r.actor_id, OWNER);
  assert.equal(r.action, 'setting.change');
  assert.equal(r.entity_type, 'platform_setting');
  assert.equal(r.school_id, null, 'platform-wide row: only platform admins can read it');
  assert.equal(r.details.from, false);
  assert.equal(r.details.to, true);
  assert.equal(r.details.op, 'update');
  assert.equal(r.details.by, 'user');
  assert.equal(r.details.by_name, ownerName);
});

test('a no-op save (same value, also via the console upsert) writes nothing', async () => {
  const before = (await rowsFor(KEY)).length;
  ok(await admin.from('platform_settings').update({ value: true }).eq('key', KEY));
  ok(await admin.from('platform_settings').upsert({ key: KEY, value: true, is_public: true, description: 'changed description only' }));
  assert.equal((await rowsFor(KEY)).length, before);
});

test('limits are logged as stored (after validation), with from and to objects', async () => {
  ok(await admin.from('platform_settings').upsert({ key: LIMIT, value: { per_user_day: 3 }, is_public: true, description: 'Usage limits & switch' }));
  const rows = await rowsFor(LIMIT);
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0].details.from, {});
  assert.deepEqual(rows[0].details.to, { per_user_day: 3 });
  // A rejected value changes nothing and logs nothing.
  assert.ok((await admin.from('platform_settings').update({ value: { per_user_day: 'lots' } }).eq('key', LIMIT)).error);
  assert.equal((await rowsFor(LIMIT)).length, 1);
});

test('changes without a signed-in user (migrations, SQL editor) are recorded as the system', async () => {
  await db.query(`update public.platform_settings set value = 'false' where key = $1`, [KEY]);
  const r = (await rowsFor(KEY)).at(-1);
  assert.equal(r.actor_id, null);
  assert.equal(r.details.by, 'system');
  assert.equal(r.details.via, 'postgres');
  assert.equal(r.details.from, true);
  assert.equal(r.details.to, false);
});

test('very long values are not copied into the log', async () => {
  const key = 'app.release_notes';
  const old = await valueOf(key);
  try {
    const long = [{ date: '2026-12-08', title: 'Long', body: 'x'.repeat(3000) }];
    ok(await admin.from('platform_settings').update({ value: long }).eq('key', key));
    const r = (await rowsFor(key)).at(-1);
    assert.equal(r.details.to.too_large_to_log, true);
    assert.ok(r.details.to.chars > 3000);
  } finally {
    await db.query(`update public.platform_settings set value = $2 where key = $1`, [key, JSON.stringify(old)]);
  }
});

test('learners, teachers and school admins cannot change settings, write or read these audit rows', async () => {
  const count = (await rowsFor(KEY)).length;
  for (const c of [learner, teacher, schoolAdmin]) {
    await c.from('platform_settings').update({ value: true }).eq('key', KEY);
    await c.from('platform_settings').upsert({ key: KEY, value: true, is_public: true });
    assert.equal(await valueOf(KEY), false, 'setting unchanged');
    assert.ok((await c.from('audit_logs').insert({ action: 'setting.change', entity_type: 'platform_setting', entity_id: KEY, details: {} })).error, 'cannot write the log');
    assert.equal(ok(await c.from('audit_logs').select('id').eq('action', 'setting.change')).length, 0, 'cannot read setting rows');
    assert.ok((await c.rpc('audit_setting_change')).error, 'trigger function is not callable');
  }
  assert.equal((await rowsFor(KEY)).length, count, 'failed attempts log nothing');
  assert.ok(ok(await admin.from('audit_logs').select('id').eq('action', 'setting.change')).length > 0, 'the platform admin reads them');
});
