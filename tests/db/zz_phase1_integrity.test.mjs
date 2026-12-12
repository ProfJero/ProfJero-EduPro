// 1.8a Quiz integrity: settings validation, admin defaults, question pools, attempt events
// (who can write and read them), short leaves and network problems not counting, warn vs submit
// at the limit, the 200-event cap, and explicit table grants. Learner, class teacher, another
// teacher, and an admin.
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

const CLASS_TEACHER = '00000000-0000-4000-a000-000000000006'; const CLASS = '00000000-0000-4000-c000-000000000010';
const QUIZ = '00000000-0000-4000-e180-000000000001'; const BANK = '00000000-0000-4000-e180-000000000002';
const Q = [1, 2, 3, 4].map((n) => `00000000-0000-4000-e180-00000000001${n}`);
let db, owner, student, other, teacher, outsider;

before(async () => {
  db = new pg.Client({ connectionString: DB_URL }); await db.connect();
  await db.query(`insert into public.question_banks (id, title, owner_id) values ($1, 'Integrity bank', $2)`, [BANK, CLASS_TEACHER]);
  for (const [i, id] of Q.entries()) {
    await db.query(`insert into public.questions (id, bank_id, type, prompt, marks) values ($1, $2, 'short_answer', $3, 2)`, [id, BANK, `Question ${i + 1}`]);
    await db.query(`insert into public.question_answer_keys (question_id, answer) values ($1, '{"accepted": ["yes"]}')`, [id]);
  }
  await db.query(`insert into public.assessments (id, title, class_id, status, max_attempts, duration_minutes, closes_at, results_visibility, created_by)
                  values ($1, 'Integrity quiz', $2, 'published', 20, 30, now() + interval '1 day', 'immediate', $3)`, [QUIZ, CLASS, CLASS_TEACHER]);
  for (const [i, id] of Q.entries()) await db.query(`insert into public.assessment_questions (assessment_id, question_id, position) values ($1, $2, $3)`, [QUIZ, id, i]);
  [owner, student, other, teacher, outsider] = await Promise.all(['owner@profjero.test', 'student@profjero.test', 'otherstudent@profjero.test', 'schoolteacher@profjero.test', 'teacher@profjero.test'].map(as));
});
after(async () => {
  await db.query(`update public.platform_settings set value = 'false' where key = 'features.quiz_integrity'`);
  await db.end();
});

const setSwitch = async (on) => ok(await owner.from('platform_settings').update({ value: on }).eq('key', 'features.quiz_integrity'));
const setIntegrity = async (v) => ok(await teacher.from('assessments').update({ integrity: v }).eq('id', QUIZ));
async function fresh() {
  await db.query(`update public.assessment_attempts set status = 'submitted', submitted_at = now() - interval '1 hour' where assessment_id = $1 and status = 'in_progress'`, [QUIZ]);
  return ok(await student.rpc('start_attempt', { p_assessment: QUIZ }), 'start');
}
const save = (c, id, events, answers = {}) => c.rpc('save_progress', { p_attempt: id, p_answers: answers, p_events: events });
const ev = (type, extra = {}) => ({ id: `${type}-${Math.random().toString(36).slice(2, 10)}`, type, at: new Date().toISOString(), seconds: 0, ...extra });

test('the new table has explicit grants: read through RLS, no direct writes, nothing for visitors', async () => {
  const { rows: [g] } = await db.query(`select has_table_privilege('authenticated', 'public.attempt_events', 'select') s,
    has_table_privilege('authenticated', 'public.attempt_events', 'insert') i, has_table_privilege('anon', 'public.attempt_events', 'select') a`);
  assert.deepEqual(g, { s: true, i: false, a: false });
  denied(await student.from('attempt_events').insert({ attempt_id: QUIZ, type: 'left', started_at: new Date().toISOString() }), 'no direct inserts');
});

test('switched off: settings are stored but nothing is applied or recorded', async () => {
  await setIntegrity({ pool_size: 2, leave_limit: 1, on_limit: 'submit' });
  const id = await fresh();
  const p = ok(await student.rpc('get_attempt', { p_attempt: id }));
  assert.equal(p.questions.length, 4, 'no pool while off');
  assert.equal(p.integrity, undefined, 'no integrity settings while off');
  const r = ok(await save(student, id, [ev('left', { seconds: 20 }), ev('left', { seconds: 20 })]));
  assert.equal(r.submitted, false);
  const { rows } = await db.query(`select count(*)::int n from public.attempt_events where attempt_id = $1`, [id]);
  assert.equal(rows[0].n, 0, 'events ignored while off');
});

test('settings are validated on the server; defaults are admin-only and never hold a pool', async () => {
  await setSwitch(true);
  denied(await teacher.from('assessments').update({ integrity: { camera: true } }).eq('id', QUIZ), 'unknown setting refused');
  denied(await teacher.from('assessments').update({ integrity: { leave_limit: 0 } }).eq('id', QUIZ), 'limit out of range');
  denied(await teacher.from('assessments').update({ integrity: { on_limit: 'expel' } }).eq('id', QUIZ), 'bad at-limit choice');
  denied(await teacher.from('assessments').update({ integrity: { block_copy: 'yes' } }).eq('id', QUIZ), 'switches are on/off');
  await setIntegrity({ pool_size: null, leave_limit: 2 });
  const { rows: [a] } = await db.query(`select integrity from public.assessments where id = $1`, [QUIZ]);
  assert.deepEqual(a.integrity, { leave_limit: 2 }, 'stored cleaned');
  const r = await teacher.from('platform_settings').update({ value: { block_copy: false } }).eq('key', 'integrity.defaults').select();
  assert.ok(r.error || !r.data?.length, 'teachers cannot change the defaults');
  denied(await owner.from('platform_settings').update({ value: { pool_size: 5 } }).eq('key', 'integrity.defaults'), 'no pool in defaults');
  ok(await owner.from('platform_settings').update({ value: { block_copy: true, watermark: true, fullscreen: false, hide_on_leave: true, leave_limit: 3, on_limit: 'warn' } }).eq('key', 'integrity.defaults'));
});

test('a question pool gives each attempt N of the assessment’s own questions, marked out of those', async () => {
  await setIntegrity({ pool_size: 2 });
  const seen = new Set();
  for (let k = 0; k < 6; k++) {
    const id = await fresh();
    const p = ok(await student.rpc('get_attempt', { p_attempt: id }));
    assert.equal(p.questions.length, 2);
    for (const q of p.questions) { assert.ok(Q.includes(q.id), 'only this assessment’s questions'); seen.add(q.id); }
    assert.equal(p.integrity.block_copy, true, 'admin default applies');
    assert.equal(p.integrity.pool_size, undefined, 'pool size is not sent to students');
    if (k === 0) {
      ok(await student.rpc('submit_attempt', { p_attempt: id }));
      const { rows: [r] } = await db.query(`select max_score::numeric m from public.assessment_results where attempt_id = $1`, [id]);
      assert.equal(Number(r.m), 4, 'max score = 2 questions × 2 marks');
    }
  }
  assert.ok(seen.size > 2, 'different students/attempts get different papers');
});

test('events: short leaves and network problems are shown but never count; resends are not duplicated', async () => {
  await setIntegrity({ leave_limit: 3, on_limit: 'warn' });
  const id = await fresh();
  const left10 = ev('left', { seconds: 10 });
  const r = ok(await save(student, id, [
    ev('left', { seconds: 2 }), left10, ev('offline', { seconds: 360 }), ev('left', { seconds: 30, offline: true }),
    ev('copy_paste', { detail: 'paste' }), ev('resize'), ev('rejoined'), { type: 'camera', at: new Date().toISOString() },
  ], { [Q[0]]: { text: 'yes' } }));
  assert.equal(r.leaves, 1, 'only the 10-second online leave counts as a leave');
  assert.equal(r.flags, 2, 'the leave and the paste attempt count');
  assert.equal(r.closed, false);
  ok(await save(student, id, [left10]), 'same event sent again');
  const { rows } = await db.query(`select type, seconds, counts, detail from public.attempt_events where attempt_id = $1 order by id`, [id]);
  assert.equal(rows.length, 7, 'unknown types dropped, resend ignored');
  assert.deepEqual(rows.map((x) => x.counts), [false, true, false, false, true, false, false]);
  assert.equal(rows[3].detail, 'While offline');
  const { rows: [ans] } = await db.query(`select response from public.attempt_answers where attempt_id = $1 and question_id = $2`, [id, Q[0]]);
  assert.deepEqual(ans.response, { text: 'yes' }, 'answers saved in the same call');

  // Who can read the timeline.
  assert.equal(ok(await student.from('attempt_events').select('id').eq('attempt_id', id)).length, 0, 'learners never read events');
  assert.equal(ok(await other.from('attempt_events').select('id').eq('attempt_id', id)).length, 0, 'another learner reads none');
  assert.equal(ok(await outsider.from('attempt_events').select('id').eq('attempt_id', id)).length, 0, 'another teacher reads none');
  assert.equal(ok(await teacher.from('attempt_events').select('id').eq('attempt_id', id)).length, 7, 'class teacher reads them');
  assert.equal(ok(await owner.from('attempt_events').select('id').eq('attempt_id', id)).length, 7, 'admin reads them');
  denied(await save(other, id, [ev('left', { seconds: 60 })]), 'nobody writes events for someone else’s attempt');

  const mine = ok(await student.rpc('get_attempt', { p_attempt: id }));
  assert.equal(mine.events, undefined, 'the student gets no timeline');
  assert.equal(mine.integrity.leaves, 1, 'only their own leave count');
  const theirs = ok(await teacher.rpc('get_attempt', { p_attempt: id }));
  assert.equal(theirs.events.length, 7, 'the teacher gets the timeline');
  const row = ok(await teacher.rpc('assessment_results_overview', { p_assessment: QUIZ })).find((x) => x.attempt_id === id);
  assert.deepEqual([row.flags, row.leaves, row.offline_seconds], [2, 1, 360]);
  denied(await outsider.rpc('assessment_results_overview', { p_assessment: QUIZ }), 'another teacher cannot see results');
});

test('warn only never submits; submit mode submits after the limit is passed', async () => {
  await setIntegrity({ leave_limit: 1, on_limit: 'warn' });
  let id = await fresh();
  let r = ok(await save(student, id, [ev('left', { seconds: 20 }), ev('left', { seconds: 20 }), ev('fullscreen_exit')]));
  assert.equal(r.submitted, false, 'warn only');
  assert.equal(r.leaves, 3);

  await setIntegrity({ leave_limit: 1, on_limit: 'submit' });
  id = await fresh();
  r = ok(await save(student, id, [ev('left', { seconds: 20 })], { [Q[0]]: { text: 'yes' } }));
  assert.equal(r.submitted, false, 'at the limit: still a warning');
  r = ok(await save(student, id, [ev('left', { seconds: 2 }), ev('copy_paste')]));
  assert.equal(r.submitted, false, 'a short leave and a paste do not use up leaves');
  r = ok(await save(student, id, [ev('left', { seconds: 20 })], { [Q[1]]: { text: 'yes' } }));
  assert.equal(r.submitted, true, 'passing the limit submits');
  assert.equal(r.closed, true);
  const { rows: [t] } = await db.query(`select status, auto_submitted, auto_reason from public.assessment_attempts where id = $1`, [id]);
  assert.deepEqual(t, { status: 'graded', auto_submitted: true, auto_reason: 'leave_limit' });
  const { rows: [res] } = await db.query(`select score::numeric s from public.assessment_results where attempt_id = $1`, [id]);
  assert.equal(Number(res.s), 4, 'answers sent with the last save were kept and marked');

  // A network problem reported just after the attempt closed is still recorded; answers are not.
  r = ok(await save(student, id, [ev('offline', { seconds: 120 })], { [Q[2]]: { text: 'yes' } }));
  assert.equal(r.closed, true);
  const { rows: late } = await db.query(`select count(*)::int n from public.attempt_events where attempt_id = $1 and type = 'offline'`, [id]);
  assert.equal(late[0].n, 1);
  const { rows: [a3] } = await db.query(`select response from public.attempt_answers where attempt_id = $1 and question_id = $2`, [id, Q[2]]);
  assert.deepEqual(a3.response ?? {}, {}, 'no answers after closing');
});

test('at most 200 events per attempt and 50 per save', async () => {
  await setIntegrity({ leave_limit: 20, on_limit: 'warn' });
  const id = await fresh();
  await db.query(`insert into public.attempt_events (attempt_id, type, started_at) select $1, 'resize', now() from generate_series(1, 198)`, [id]);
  ok(await save(student, id, [ev('resize'), ev('resize'), ev('resize'), ev('resize')]));
  const { rows } = await db.query(`select count(*)::int n from public.attempt_events where attempt_id = $1`, [id]);
  assert.equal(rows[0].n, 200);
  denied(await save(student, id, Array.from({ length: 51 }, () => ev('resize'))), 'too many in one save');
});
