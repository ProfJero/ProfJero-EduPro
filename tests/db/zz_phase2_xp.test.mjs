// Phase 2.3 · XP and rankings (features.xp_rankings). XP once per thing, daily caps (lesson 100, helpful 25),
// helpful only from the asker or a teacher, weekly board from Monday 00:00 Ghana time, one "Hide my name",
// teachers never ranked, learners see the top 10 and only their own class.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { createClient } from '@supabase/supabase-js';

const URL = process.env.SUPABASE_URL ?? 'http://127.0.0.1:54321';
const ANON = process.env.SUPABASE_ANON_KEY;
const DB_URL = process.env.DB_URL ?? 'postgresql://postgres:postgres@127.0.0.1:54322/postgres';
const mk = () => createClient(URL, ANON, { auth: { persistSession: false, autoRefreshToken: false } });
async function as(email) { const c = mk(); const { error } = await c.auth.signInWithPassword({ email, password: 'DevPassw0rd!' }); if (error) throw error; return c; }
const denied = (r, m) => assert.ok(r.error, m ?? 'expected an error');
const ok = (r, m) => { assert.ifError(r.error, m); return r.data; };

const SCHOOL = '00000000-0000-4000-b000-000000000001';
const CLASS = '00000000-0000-4000-c000-000000000010'; // schoolteacher@ teaches; student@ is in it
const KOFI = '00000000-0000-4000-a000-000000000007'; // student@
const AMA = '00000000-0000-4000-a000-000000000003'; // learner@ (added to the class here)
const EFUA = '00000000-0000-4000-a000-000000000004'; // learner2@ (added to the class here)
const TEACHER = '00000000-0000-4000-a000-000000000006'; // schoolteacher@
const COURSE = '00000000-0000-4000-d000-000000000001';
const ASSESSMENT = '00000000-0000-4000-e300-000000000001';

let db, kofi, ama, teacher, admin, other;
const setSwitch = (on) => db.query(`update public.platform_settings set value = $1::jsonb where key = 'features.xp_rankings'`, [JSON.stringify(on)]);
const setLimit = (v) => db.query(`update public.platform_settings set value = $1::jsonb where key = 'limits.xp'`, [JSON.stringify(v)]);
const xp = async (u) => (await db.query(`select coalesce((select xp from public.user_progress where user_id = $1), 0) x`, [u])).rows[0].x;
const events = async (u, reason) => (await db.query(`select * from public.xp_events where user_id = $1 and reason = $2`, [u, reason])).rows;
const award = async (u, reason, ref = randomUUID()) => (await db.query(`select private.award_xp($1, $2, $3) n`, [u, reason, ref])).rows[0].n;

before(async () => {
  db = new pg.Client({ connectionString: DB_URL }); await db.connect();
  for (const u of [AMA, EFUA]) {
    await db.query(`insert into public.school_memberships (school_id, user_id, role) values ($1, $2, 'student') on conflict do nothing`, [SCHOOL, u]);
    await db.query(`insert into public.class_enrolments (class_id, user_id, status) values ($1, $2, 'active') on conflict (class_id, user_id) do update set status = 'active'`, [CLASS, u]);
    // earlier test files may have made them staff somewhere; here they are plain learners
    await db.query(`delete from public.user_roles where user_id = $1 and role <> 'learner'`, [u]);
    await db.query(`delete from public.school_memberships where user_id = $1 and role in ('teacher', 'school_admin')`, [u]);
  }
  await db.query(`delete from public.xp_events`);
  await db.query(`update public.learner_prefs set hide_name = false`);
  await db.query(`update public.profiles set leaderboard_opt_out = false`);
  [kofi, ama, teacher, admin, other] = await Promise.all(['student@profjero.test', 'learner@profjero.test', 'schoolteacher@profjero.test', 'owner@profjero.test', 'otherstudent@profjero.test'].map(as));
});
after(async () => { await setSwitch(false); await setLimit({}); await db.end(); });

test('switched off: XP works as before and there are no rankings', async () => {
  await setSwitch(false);
  const x0 = await xp(KOFI);
  await db.query(`insert into public.learning_activity (user_id, kind, course_id) values ($1, 'lesson_completed', $2)`, [KOFI, COURSE]);
  assert.equal(await xp(KOFI) - x0, 10, 'old rule: 10 per lesson');
  assert.equal((await events(KOFI, 'lesson')).length, 0);
  denied(await kofi.rpc('class_rankings', { p_class: CLASS }), 'no rankings while off');
  assert.equal(await award(KOFI, 'lesson'), 0);
});

test('XP once per thing; lesson XP capped at 100 a day (editable)', async () => {
  await setSwitch(true);
  const lesson = (await db.query(`select id from public.lessons where course_id = $1 limit 1`, [COURSE])).rows[0].id;
  const x0 = await xp(KOFI);
  for (let i = 0; i < 2; i++) await db.query(`insert into public.learning_activity (user_id, kind, course_id, lesson_id) values ($1, 'lesson_completed', $2, $3)`, [KOFI, COURSE, lesson]);
  assert.equal(await xp(KOFI) - x0, 10, 'the same lesson twice gives 10 once');
  assert.equal((await events(KOFI, 'lesson')).length, 1);
  let given = 0; for (let i = 0; i < 12; i++) given += await award(KOFI, 'lesson');
  assert.equal(given, 90, 'the rest of the 100 a day, then nothing');
  assert.equal((await db.query(`select sum(points)::int s from public.xp_events where user_id = $1 and reason = 'lesson'`, [KOFI])).rows[0].s, 100);
  await setLimit({ lesson_day_cap: 120 });
  assert.equal(await award(KOFI, 'lesson'), 10, 'the cap is editable');
  await setLimit({ lesson: 0 });
  assert.equal(await award(KOFI, 'lesson'), 0, 'points can be set to 0');
  await setLimit({});
});

test('assessment and assignment hand-ins: 20 for the first submission only; challenges 10 (+5 all correct)', async () => {
  await setSwitch(true);
  const x0 = await xp(AMA);
  await db.query(`insert into public.assessment_attempts (assessment_id, user_id, attempt_no, status, submitted_at) values ($1, $2, 91, 'submitted', now())`, [ASSESSMENT, AMA]);
  await db.query(`insert into public.assessment_attempts (assessment_id, user_id, attempt_no, status, submitted_at) values ($1, $2, 92, 'submitted', now())`, [ASSESSMENT, AMA]);
  assert.equal(await xp(AMA) - x0, 20, 'an extra attempt adds nothing');
  assert.equal(await award(AMA, 'challenge'), 10);
  assert.equal(await award(AMA, 'challenge_perfect'), 5);
});

test('helpful: only the asker or a teacher; at most 25 a day', async () => {
  await setSwitch(true);
  const q = randomUUID(); const a = randomUUID(); const a2 = randomUUID();
  await db.query(`insert into public.classroom_messages (id, room_type, room_id, user_id, body) values ($1, 'class', $2, $3, 'How do I start?')`, [q, CLASS, KOFI]);
  await db.query(`insert into public.classroom_messages (id, room_type, room_id, user_id, body, parent_id) values ($1, 'class', $2, $3, 'Open the editor.', $4), ($5, 'class', $2, $3, 'Then press Run.', $4)`, [a, CLASS, AMA, q, a2]);
  const x0 = await xp(AMA);
  // a classmate who did not ask: no XP
  ok(await (await as('learner2@profjero.test')).from('message_reactions').insert({ message_id: a, user_id: EFUA, kind: 'helpful' }));
  assert.equal(await xp(AMA) - x0, 0, 'friends trading reactions earn nothing');
  // the asker: 5
  ok(await kofi.from('message_reactions').insert({ message_id: a, user_id: KOFI, kind: 'helpful' }));
  assert.equal(await xp(AMA) - x0, 5);
  // the teacher on the same answer, then acceptance: still once
  ok(await teacher.from('message_reactions').insert({ message_id: a, user_id: TEACHER, kind: 'helpful' }));
  ok(await kofi.rpc('accept_answer', { p_message: a }));
  assert.equal(await xp(AMA) - x0, 5, 'one answer counts once');
  // a teacher marks another answer helpful: 5
  ok(await teacher.from('message_reactions').insert({ message_id: a2, user_id: TEACHER, kind: 'helpful' }));
  assert.equal(await xp(AMA) - x0, 10);
  let given = 0; for (let i = 0; i < 6; i++) given += await award(AMA, 'helpful');
  assert.equal(given, 15, 'capped at 25 helpful XP a day');
});

test('rankings: weekly from Monday 00:00 Ghana time, top 10 for learners, teachers never ranked, other classes refused', async () => {
  await setSwitch(true);
  await db.query(`delete from public.xp_events`);
  await db.query(`insert into public.xp_events (user_id, reason, ref_id, points) values ($1, 'lesson', gen_random_uuid(), 30), ($2, 'lesson', gen_random_uuid(), 50), ($3, 'lesson', gen_random_uuid(), 40)`, [KOFI, AMA, TEACHER]);
  // last week: does not count this week
  await db.query(`insert into public.xp_events (user_id, reason, ref_id, points, created_at)
    values ($1, 'lesson', gen_random_uuid(), 500, (date_trunc('week', private.accra_today())::timestamp at time zone 'Africa/Accra') - interval '1 minute')`, [KOFI]);
  const r = ok(await kofi.rpc('class_rankings', { p_class: CLASS, p_period: 'week' }));
  assert.equal(r.period, 'week');
  const monday = new Date(r.week_start + 'T00:00:00Z');
  assert.equal(monday.getUTCDay(), 1, 'the week starts on Monday');
  assert.equal(new Date(r.resets_at).getTime(), monday.getTime() + 7 * 86400000, 'resets next Monday 00:00 Ghana time (GMT)');
  assert.deepEqual(r.top.map((t) => [t.rank, t.xp]), [[1, 50], [2, 30]], 'the teacher is not ranked; last week is not counted');
  assert.equal(r.top[1].name, 'Kofi A. (you)');
  assert.deepEqual(r.me, { rank: 2, xp: 30 });
  // all time uses the existing XP total
  const all = ok(await kofi.rpc('class_rankings', { p_class: CLASS, p_period: 'all' }));
  assert.equal(all.period, 'all');
  assert.ok(all.top.every((t) => !t.name.startsWith('Kwame Owusu')), 'short names only');
  // access
  denied(await other.rpc('class_rankings', { p_class: CLASS }), 'a learner in another class is refused');
  ok(await teacher.rpc('class_rankings', { p_class: CLASS }));
  ok(await admin.rpc('class_rankings', { p_class: CLASS }));
  // learners see at most 10; teachers see everyone
  for (let i = 0; i < 12; i++) {
    const u = (await db.query(`select id from auth.users where email = $1`, [`xp${i}@profjero.test`])).rows[0]?.id
      ?? (await db.query(`insert into auth.users (id, instance_id, aud, role, email, raw_user_meta_data) values (gen_random_uuid(), '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', $1, $2) returning id`, [`xp${i}@profjero.test`, { full_name: `Pupil Number${i}` }])).rows[0].id;
    await db.query(`insert into public.school_memberships (school_id, user_id, role) values ($1, $2, 'student') on conflict do nothing`, [SCHOOL, u]);
    await db.query(`insert into public.class_enrolments (class_id, user_id, status) values ($1, $2, 'active') on conflict (class_id, user_id) do update set status = 'active'`, [CLASS, u]);
    await db.query(`insert into public.xp_events (user_id, reason, ref_id, points) values ($1, 'lesson', gen_random_uuid(), $2)`, [u, 100 + i]);
  }
  const lw = ok(await kofi.rpc('class_rankings', { p_class: CLASS }));
  assert.equal(lw.top.length, 10, 'learners see the top 10');
  assert.equal(lw.players, 14);
  assert.deepEqual(lw.me, { rank: 14, xp: 30 }, 'and their own place');
  const tw = ok(await teacher.rpc('class_rankings', { p_class: CLASS }));
  assert.equal(tw.top.length, 14, 'teachers see the whole class');
});

test('one Hide my name for every board: learners see "Hidden name", the teacher sees the name; old Arena opt-outs stay hidden', async () => {
  await setSwitch(true);
  // Arena opt-out (old setting) now hides on the class boards too
  await db.query(`insert into public.xp_events (user_id, reason, ref_id, points) values ($1, 'lesson', gen_random_uuid(), 1000)`, [AMA]); // top of the board
  await db.query(`update public.profiles set leaderboard_opt_out = true where id = $1`, [AMA]);
  assert.equal((await db.query(`select hide_name from public.learner_prefs where user_id = $1`, [AMA])).rows[0].hide_name, true);
  const k = ok(await kofi.rpc('class_rankings', { p_class: CLASS }));
  assert.ok(k.top.some((t) => t.name === 'Hidden name'), 'classmates see Hidden name');
  assert.ok(!k.top.some((t) => t.name.startsWith('Kwame')), 'not the real name');
  const t = ok(await teacher.rpc('class_rankings', { p_class: CLASS }));
  assert.ok(t.top.some((x) => x.name === 'Kwame O.' && x.hidden), 'the teacher sees it, marked hidden');
  // switching it off in one place switches it off everywhere
  ok(await ama.rpc('set_hide_name', { p_hide: false }));
  assert.equal((await db.query(`select leaderboard_opt_out o from public.profiles where id = $1`, [AMA])).rows[0].o, false);
});

test('xp_events: learners read only their own rows and cannot write any', async () => {
  const mine = ok(await kofi.from('xp_events').select('user_id'));
  assert.ok(mine.length > 0 && mine.every((r) => r.user_id === KOFI));
  denied(await kofi.from('xp_events').insert({ user_id: KOFI, reason: 'lesson', ref_id: randomUUID(), points: 1000 }), 'no writing XP');
  assert.equal((ok(await teacher.from('xp_events').select('user_id').eq('user_id', KOFI))).length, 0, 'teachers read rankings, not rows');
  await assert.rejects(db.query(`update public.platform_settings set value = '{"lesson_day_cap": "lots"}' where key = 'limits.xp'`));
});
