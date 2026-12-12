// Background saves fixed without extra requests: "Resume" saved by complete_lesson; "last active" stamped by
// my_context at most once a day; appearance settings saved on change (the owner may update their own row only).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { createClient } from '@supabase/supabase-js';

const URL = process.env.SUPABASE_URL ?? 'http://127.0.0.1:54321';
const ANON = process.env.SUPABASE_ANON_KEY;
const DB_URL = process.env.DB_URL ?? 'postgresql://postgres:postgres@127.0.0.1:54322/postgres';
const mk = () => createClient(URL, ANON, { auth: { persistSession: false, autoRefreshToken: false } });
async function as(email) { const c = mk(); const { error } = await c.auth.signInWithPassword({ email, password: 'DevPassw0rd!' }); if (error) throw error; return c; }
const ok = (r, m) => { assert.ifError(r.error, m); return r.data; };
const KWAME = '00000000-0000-4000-a000-000000000003';
const KOFI = '00000000-0000-4000-a000-000000000007';

let db, kwame, kofi, teacher;
before(async () => {
  db = new pg.Client({ connectionString: DB_URL }); await db.connect();
  [kwame, kofi, teacher] = await Promise.all(['learner@profjero.test', 'student@profjero.test', 'schoolteacher@profjero.test'].map(as));
});
after(async () => { await db.end(); });

test('my_context stamps "last active" at most once a day; teachers see it on the class list', async () => {
  await db.query(`update public.profiles set last_seen_at = null where id = $1`, [KOFI]);
  ok(await kofi.rpc('my_context'));
  const first = (await db.query(`select last_seen_at from public.profiles where id = $1`, [KOFI])).rows[0].last_seen_at;
  assert.ok(first, 'stamped on the first start-up');
  ok(await kofi.rpc('my_context'));
  const again = (await db.query(`select last_seen_at from public.profiles where id = $1`, [KOFI])).rows[0].last_seen_at;
  assert.equal(again.getTime(), first.getTime(), 'not again the same day');
  await db.query(`update public.profiles set last_seen_at = now() - interval '3 days' where id = $1`, [KOFI]);
  ok(await kofi.rpc('my_context'));
  const next = (await db.query(`select last_seen_at > now() - interval '1 minute' fresh from public.profiles where id = $1`, [KOFI])).rows[0].fresh;
  assert.equal(next, true, 'stamped again on a new day');
  const roster = ok(await teacher.rpc('class_roster', { p_class: '00000000-0000-4000-c000-000000000010' }));
  assert.ok(roster.find((r) => r.user_id === KOFI).last_seen_at, 'the class teacher sees it');
  assert.ok((await kofi.rpc('class_roster', { p_class: '00000000-0000-4000-c000-000000000010' })).error, 'students do not');
  assert.ok(ok(await kofi.rpc('my_context')).user_id, 'my_context still returns the context');
});

test('appearance settings: a user saves their own, never someone else’s', async () => {
  ok(await kwame.from('profiles').update({ preferences: { theme: 'dark' } }).eq('id', KWAME));
  assert.deepEqual((await db.query(`select preferences from public.profiles where id = $1`, [KWAME])).rows[0].preferences, { theme: 'dark' });
  await kwame.from('profiles').update({ preferences: { theme: 'light' } }).eq('id', KOFI);
  assert.notDeepEqual((await db.query(`select preferences from public.profiles where id = $1`, [KOFI])).rows[0].preferences, { theme: 'light' });
});

test('completing a lesson saves "Resume" as the next lesson, with no separate request', async () => {
  const c = (await db.query(`select l.course_id, array_agg(l.id order by m.position, l.position, l.id::text) ids
      from public.lessons l join public.course_modules m on m.id = l.module_id
     where l.status = 'published' and m.status = 'published' group by l.course_id having count(*) >= 2 limit 1`)).rows[0];
  assert.ok(c, 'seed has a course with two lessons');
  await db.query(`insert into public.course_enrolments (course_id, user_id, status) values ($1, $2, 'active')
    on conflict (course_id, user_id) do update set status = 'active', last_lesson_id = null`, [c.course_id, KWAME]);
  ok(await kwame.rpc('complete_lesson', { p_lesson: c.ids[0] }));
  const row = (await db.query(`select last_lesson_id from public.course_enrolments where course_id = $1 and user_id = $2`, [c.course_id, KWAME])).rows[0];
  assert.equal(row.last_lesson_id, c.ids[1]);
  ok(await kwame.rpc('complete_lesson', { p_lesson: c.ids.at(-1) }));
  const last = (await db.query(`select last_lesson_id from public.course_enrolments where course_id = $1 and user_id = $2`, [c.course_id, KWAME])).rows[0];
  assert.equal(last.last_lesson_id, c.ids.at(-1), 'the last lesson stays as Resume');
});
