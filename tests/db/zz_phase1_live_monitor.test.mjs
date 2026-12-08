// 1.8c Live monitor and alerts: who can open the monitor (learner no, another teacher no, class teacher
// and admin yes), switch off refused, the 15-second floor, progress without answers; alerts over the leave
// limit and on automatic submission to the creator and the class's teachers only, at most one per 10
// minutes, "Alert me" off and the console switch off stop them, network events never alert.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createClient } from '@supabase/supabase-js';
import pg from 'pg';

const URL = process.env.SUPABASE_URL ?? 'http://127.0.0.1:54321';
const ANON = process.env.SUPABASE_ANON_KEY;
const DB_URL = process.env.DB_URL ?? 'postgresql://postgres:postgres@127.0.0.1:54322/postgres';
const mk = () => createClient(URL, ANON, { auth: { persistSession: false, autoRefreshToken: false } });
async function as(email) { const c = mk(); const { error } = await c.auth.signInWithPassword({ email, password: 'DevPassw0rd!' }); if (error) throw error; return c; }
const denied = (r, m) => assert.ok(r.error, m ?? 'expected an error');
const ok = (r, m) => { assert.ifError(r.error, m); return r.data; };

const CREATOR = '00000000-0000-4000-a000-000000000006'; const CO_TEACHER = '00000000-0000-4000-a000-000000000002';
const SCHOOL_ADMIN = '00000000-0000-4000-a000-000000000005'; const STUDENT = '00000000-0000-4000-a000-000000000007';
const CLASS = '00000000-0000-4000-c000-000000000010'; const NOT_STARTED = '00000000-0000-4000-a000-000000000003';
const QUIZ = '00000000-0000-4000-e1c0-000000000001'; const BANK = '00000000-0000-4000-e1c0-000000000002';
const Q = [1, 2, 3].map((n) => `00000000-0000-4000-e1c0-00000000001${n}`);
let db, owner, student, other, teacher, coTeacher;

before(async () => {
  db = new pg.Client({ connectionString: DB_URL }); await db.connect();
  await db.query(`insert into public.question_banks (id, title, owner_id) values ($1, 'Monitor bank', $2)`, [BANK, CREATOR]);
  for (const [i, id] of Q.entries()) await db.query(`insert into public.questions (id, bank_id, type, prompt, marks) values ($1, $2, 'short_answer', $3, 1)`, [id, BANK, `Q${i + 1}`]);
  await db.query(`insert into public.assessments (id, title, class_id, status, max_attempts, duration_minutes, closes_at, results_visibility, created_by, integrity)
                  values ($1, 'Monitor quiz', $2, 'published', 50, 30, now() + interval '1 day', 'manual', $3, '{"leave_limit": 2, "on_limit": "warn"}')`, [QUIZ, CLASS, CREATOR]);
  for (const [i, id] of Q.entries()) await db.query(`insert into public.assessment_questions (assessment_id, question_id, position) values ($1, $2, $3)`, [QUIZ, id, i]);
  // A second teacher on the class (fixture: skips the school-membership check, as the seed does).
  await db.query(`set session_replication_role = replica`);
  await db.query(`insert into public.class_teachers (class_id, user_id) values ($1, $2) on conflict do nothing`, [CLASS, CO_TEACHER]);
  await db.query(`insert into public.class_enrolments (class_id, user_id, status) values ($1, $2, 'active') on conflict do nothing`, [CLASS, NOT_STARTED]);
  await db.query(`set session_replication_role = default`);
  [owner, student, other, teacher, coTeacher] = await Promise.all(['owner@profjero.test', 'student@profjero.test', 'otherstudent@profjero.test', 'schoolteacher@profjero.test', 'teacher@profjero.test'].map(as));
});
after(async () => {
  await db.query(`delete from public.class_teachers where class_id = $1 and user_id = $2`, [CLASS, CO_TEACHER]);
  await db.query(`delete from public.class_enrolments where class_id = $1 and user_id = $2`, [CLASS, NOT_STARTED]);
  for (const k of ['live_monitor', 'quiz_integrity']) await db.query(`update public.platform_settings set value = 'false' where key = $1`, [`features.${k}`]);
  await db.query(`update public.platform_settings set value = '{}' where key in ('limits.integrity_alerts', 'limits.live_monitor')`);
  await db.end();
});
const setSwitch = async (k, on) => ok(await owner.from('platform_settings').update({ value: on }).eq('key', `features.${k}`));
const setLimit = async (k, v) => ok(await owner.from('platform_settings').update({ value: v }).eq('key', `limits.${k}`));
const resetFloor = () => db.query(`delete from private.monitor_calls`);
const monitor = async (c) => { await resetFloor(); return c.rpc('live_monitor', { p_assessment: QUIZ }); };
async function fresh() {
  await db.query(`update public.assessment_attempts set status = 'submitted', submitted_at = now() where assessment_id = $1 and status = 'in_progress'`, [QUIZ]);
  await db.query(`delete from public.notifications where type = 'integrity_alert'`);
  return ok(await student.rpc('start_attempt', { p_assessment: QUIZ }));
}
const leave = () => ({ id: `left-${Math.random().toString(36).slice(2, 10)}`, type: 'left', at: new Date().toISOString(), seconds: 20 });
const save = (id, events, answers = {}) => student.rpc('save_progress', { p_attempt: id, p_answers: answers, p_events: events });
const alerts = async () => (await db.query(`select user_id, title, link, data from public.notifications where type = 'integrity_alert' order by created_at`)).rows;

test('switched off: nobody gets the monitor except a platform admin previewing it', async () => {
  denied(await monitor(teacher), 'teacher refused while off');
  ok(await monitor(owner), 'admin preview');
});

test('who can open the monitor: class teacher and admin yes; learner and another class’s teacher no', async () => {
  await setSwitch('live_monitor', true);
  ok(await monitor(teacher));
  ok(await monitor(owner));
  denied(await monitor(student), 'learner refused');
  denied(await monitor(other), 'another learner refused');
  const outsider = await as('otheradmin@profjero.test');
  denied(await monitor(outsider), 'a teacher/admin of another school refused');
  await setLimit('live_monitor', { enabled: false });
  denied(await monitor(teacher), 'console switch off');
  await setLimit('live_monitor', {});
});

test('one row per student with progress, flags and last contact — never answers; the 15-second floor', async () => {
  await setSwitch('quiz_integrity', true);
  const id = await fresh();
  ok(await save(id, [{ id: 'off-1', type: 'offline', at: new Date().toISOString(), seconds: 120 }], { [Q[0]]: { text: 'secret answer' } }));
  const r = ok(await monitor(teacher));
  assert.equal(r.interval_seconds, 20);
  assert.equal(r.pause_minutes, 60);
  const row = r.rows.find((x) => x.user_id === STUDENT);
  assert.equal(row.status, 'in_progress'); assert.equal(row.answered, 1); assert.equal(row.total, 3);
  assert.equal(row.offline_seconds, 120); assert.equal(row.flags, 0);
  assert.ok(row.last_contact);
  assert.ok(!JSON.stringify(r).includes('secret answer'), 'no answers in the monitor');
  assert.equal(r.rows.find((x) => x.user_id === NOT_STARTED)?.status, 'not_started', 'students who have not started are listed');
  // Two calls in a row: the second is not run.
  const again = ok(await teacher.rpc('live_monitor', { p_assessment: QUIZ }));
  assert.equal(again.too_soon, true); assert.ok(again.retry_in > 0 && again.retry_in <= 15);
  assert.equal(again.rows, undefined);
});

test('alerts stay off until the admin switches them on', async () => {
  const id = await fresh();
  ok(await save(id, [leave(), leave(), leave()]));
  assert.equal((await alerts()).length, 0);
});

test('over the leave limit: the creator and the class’s teachers are alerted, once per 10 minutes; network events never alert', async () => {
  await setLimit('integrity_alerts', { enabled: true });
  const id = await fresh();
  ok(await save(id, [{ id: 'off-2', type: 'offline', at: new Date().toISOString(), seconds: 600 }, { ...leave(), offline: true }]));
  assert.equal((await alerts()).length, 0, 'offline and leaves while offline never alert');
  ok(await save(id, [leave(), leave()]));
  assert.equal((await alerts()).length, 0, 'at the limit (2 of 2): no alert yet');
  ok(await save(id, [leave()]));
  let a = await alerts();
  assert.deepEqual(a.map((x) => x.user_id).sort(), [CO_TEACHER, CREATOR].sort(), 'creator and class teacher; not the school admin, not the student');
  assert.ok(!a.some((x) => x.user_id === SCHOOL_ADMIN || x.user_id === STUDENT));
  assert.match(a[0].title, /left the quiz 3 times \(limit 2\)/);
  assert.equal(a[0].link, `/teach/assessments/${QUIZ}?tab=live`);
  ok(await save(id, [leave()]));
  assert.equal((await alerts()).length, 2, 'no second alert within 10 minutes');
  await db.query(`update public.assessment_attempts set alerted_at = now() - interval '11 minutes' where id = $1`, [id]);
  ok(await save(id, [leave()]));
  assert.equal((await alerts()).length, 4, 'after 10 minutes, one more');
  // Saving without a new leave does not alert again.
  await db.query(`update public.assessment_attempts set alerted_at = now() - interval '11 minutes' where id = $1`, [id]);
  ok(await save(id, [], { [Q[1]]: { text: 'x' } }));
  assert.equal((await alerts()).length, 4);
  // The teachers can read their alerts; the student cannot see them.
  const mine = ok(await coTeacher.from('notifications').select('title').eq('type', 'integrity_alert'));
  assert.equal(mine.length, 2);
  assert.equal(ok(await student.from('notifications').select('id').eq('type', 'integrity_alert')).length, 0);
});

test('automatic submission alerts the teachers', async () => {
  ok(await teacher.from('assessments').update({ integrity: { leave_limit: 1, on_limit: 'submit' } }).eq('id', QUIZ));
  const id = await fresh();
  const r = ok(await save(id, [leave(), leave()]));
  assert.equal(r.submitted, true);
  const a = await alerts();
  assert.equal(a.filter((x) => x.data.reason === 'auto_submit').length, 2);
  assert.match(a.find((x) => x.data.reason === 'auto_submit').title, /submitted automatically/);
});

test('"Alert me" off stops alerts for that assessment', async () => {
  ok(await teacher.from('assessments').update({ integrity: { leave_limit: 1, on_limit: 'warn' }, alert_teachers: false }).eq('id', QUIZ));
  const id = await fresh();
  ok(await save(id, [leave(), leave(), leave()]));
  assert.equal((await alerts()).length, 0);
  ok(await teacher.from('assessments').update({ alert_teachers: true }).eq('id', QUIZ));
});
