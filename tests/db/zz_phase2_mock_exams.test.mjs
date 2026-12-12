// Phase 2.6 · Mock exams (features.mock_exams): sections with their own pools, "answer any N" (best N count),
// strict mock settings, results on a release date, section subtotals. Learners only ever see their own results.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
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
const CLASS = '00000000-0000-4000-c000-000000000010';
const KWAME = '00000000-0000-4000-a000-000000000003';
const TEACHER = '00000000-0000-4000-a000-000000000006';
const id = (k, i) => `00000000-0000-4000-${k}-0000000027${String(i).padStart(2, '0')}`;
const BANK = id('e000', 0);
const OBJ = [1, 2, 3, 4, 5, 6].map((i) => id('e100', i)); // Section A: 6 objective questions, 4 drawn
const THEORY = [7, 8, 9].map((i) => id('e100', i)); // Section B: essays worth 10, 10 and 5; answer any 2
const RIGHT = (i) => id('e200', i); const WRONG = (i) => id('e201', i);
const MOCK = id('e300', 1);
const SECTIONS = [{ title: 'Section A: Objective', instructions: 'Answer all.', pool_size: 4 }, { title: 'Section B: Theory', instructions: 'Answer any 2.', best: 2 }];

let db, kofi, kwame, teacher, other, admin;
const sw = (on) => db.query(`update public.platform_settings set value = $1::jsonb where key = 'features.mock_exams'`, [JSON.stringify(on)]);

before(async () => {
  db = new pg.Client({ connectionString: DB_URL }); await db.connect();
  await db.query(`insert into public.school_memberships (school_id, user_id, role) values ($1, $2, 'student') on conflict do nothing`, [SCHOOL, KWAME]);
  await db.query(`insert into public.class_enrolments (class_id, user_id, status) values ($1, $2, 'active') on conflict (class_id, user_id) do update set status = 'active'`, [CLASS, KWAME]);
  await db.query(`insert into public.question_banks (id, title, owner_id, school_id) values ($1, 'Mock bank', $2, $3) on conflict do nothing`, [BANK, TEACHER, SCHOOL]);
  for (const [i, q] of OBJ.entries()) {
    await db.query(`insert into public.questions (id, bank_id, type, prompt) values ($1, $2, 'multiple_choice', $3) on conflict do nothing`, [q, BANK, `Objective ${i + 1}?`]);
    await db.query(`insert into public.question_options (id, question_id, label, position) values ($1, $3, 'Right', 0), ($2, $3, 'Wrong', 1) on conflict do nothing`, [RIGHT(i + 1), WRONG(i + 1), q]);
    await db.query(`insert into public.question_answer_keys (question_id, answer) values ($1, $2) on conflict do nothing`, [q, { correct: [RIGHT(i + 1)] }]);
  }
  for (const [i, q] of THEORY.entries()) await db.query(`insert into public.questions (id, bank_id, type, prompt, marks) values ($1, $2, 'essay', $3, $4) on conflict do nothing`, [q, BANK, `Theory ${i + 1}`, [10, 10, 5][i]]);
  await db.query(`insert into public.assessments (id, title, kind, class_id, created_by, status) values ($1, 'Mock exam', 'quiz', $2, $3, 'draft')`, [MOCK, CLASS, TEACHER]);
  for (const [i, q] of OBJ.entries()) await db.query(`insert into public.assessment_questions (assessment_id, question_id, position, section) values ($1, $2, $3, 1)`, [MOCK, q, i]);
  for (const [i, q] of THEORY.entries()) await db.query(`insert into public.assessment_questions (assessment_id, question_id, position, section) values ($1, $2, $3, 2)`, [MOCK, q, 10 + i]);
  [kofi, kwame, teacher, other, admin] = await Promise.all(['student@profjero.test', 'learner@profjero.test', 'schoolteacher@profjero.test', 'teacher@profjero.test', 'owner@profjero.test'].map(as));
});
after(async () => { await sw(false); await db.query(`delete from public.assessments where id = $1`, [MOCK]); await db.end(); });

test('switched off: a teacher cannot turn an exam into a mock or add sections', async () => {
  await sw(false);
  denied(await teacher.from('assessments').update({ mock: true }).eq('id', MOCK).select('id'));
  denied(await teacher.from('assessments').update({ sections: SECTIONS }).eq('id', MOCK).select('id'));
  denied(await teacher.from('assessments').update({ results_release_at: new Date(Date.now() + 864e5).toISOString() }).eq('id', MOCK).select('id'));
});

test('a mock is always an exam with one attempt and no instant results; it needs a time limit to publish', async () => {
  await sw(true);
  ok(await teacher.from('assessments').update({ mock: true, sections: SECTIONS, max_attempts: 3, results_visibility: 'immediate', results_release_at: new Date(Date.now() + 864e5).toISOString() }).eq('id', MOCK));
  const a = (await db.query(`select kind, max_attempts, results_visibility, sections from public.assessments where id = $1`, [MOCK])).rows[0];
  assert.deepEqual([a.kind, a.max_attempts, a.results_visibility], ['exam', 1, 'manual']);
  assert.deepEqual(a.sections.map((s) => [s.title, s.pool_size, s.best]), [['Section A: Objective', 4, null], ['Section B: Theory', null, 2]]);
  denied(await teacher.from('assessments').update({ status: 'published' }).eq('id', MOCK).select('id'), 'no time limit yet');
  ok(await teacher.from('assessments').update({ duration_minutes: 90, status: 'published' }).eq('id', MOCK));
  denied(await teacher.from('assessments').update({ sections: [{ title: '' }] }).eq('id', MOCK).select('id'), 'a section needs a title');
  denied(await teacher.from('assessments').update({ sections: Array(7).fill({ title: 'S' }) }).eq('id', MOCK).select('id'), 'at most 6 sections');
  const r = await other.from('assessments').update({ title: 'Hacked' }).eq('id', MOCK).select('id');
  assert.ok(r.error || r.data.length === 0, 'another teacher changes nothing');
});

let T1;
test('each student draws 4 of the 6 Section A questions, then all of Section B; the strict timer runs from the start', async () => {
  await sw(true);
  T1 = ok(await kofi.rpc('start_attempt', { p_assessment: MOCK }));
  const T2 = ok(await kwame.rpc('start_attempt', { p_assessment: MOCK }));
  for (const t of [T1, T2]) {
    const row = (await db.query(`select question_order, extract(epoch from deadline_at - started_at)::int secs from public.assessment_attempts where id = $1`, [t])).rows[0];
    assert.equal(row.question_order.length, 7);
    assert.ok(row.question_order.slice(0, 4).every((q) => OBJ.includes(q)), 'Section A first, 4 of its 6');
    assert.deepEqual(row.question_order.slice(4), THEORY, 'then Section B');
    assert.equal(row.secs, 90 * 60);
  }
  const p = ok(await kofi.rpc('get_attempt', { p_attempt: T1 }));
  assert.equal(p.assessment.mock, true);
  assert.deepEqual(p.assessment.sections.map((s) => [s.section, s.title, s.best, s.count]), [[1, 'Section A: Objective', null, 4], [2, 'Section B: Theory', 2, 3]]);
  assert.ok(!('pool_size' in p.assessment.sections[0]), 'the pool size is not sent to students');
  assert.deepEqual(p.questions.map((q) => q.section), [1, 1, 1, 1, 2, 2, 2]);
  await db.query(`update public.assessment_attempts set status = 'submitted', submitted_at = now() where id = $1`, [T2]);
  denied(await kwame.rpc('start_attempt', { p_assessment: MOCK }), 'one attempt only');
});

test('network problems never count against a student: offline time goes back on the mock timer (max 10 min per attempt)', async () => {
  await sw(true);
  const T2 = (await db.query(`select id from public.assessment_attempts where assessment_id = $1 and user_id = $2`, [MOCK, KWAME])).rows[0].id;
  const q = (await db.query(`select question_order[1] q from public.assessment_attempts where id = $1`, [T2])).rows[0].q;
  const i = OBJ.indexOf(q) + 1;
  // Kwame's phone lost signal 8 minutes ago; the deadline passed 3 minutes ago while he was offline.
  await db.query(`update public.assessment_attempts set status = 'in_progress', submitted_at = null, started_at = now() - interval '95 minutes',
    last_seen_at = now() - interval '8 minutes', last_answer_at = null, deadline_at = now() - interval '3 minutes', offline_credit_seconds = 0 where id = $1`, [T2]);
  denied(await kofi.rpc('save_progress', { p_attempt: T2, p_answers: {}, p_offline_seconds: 300 }), 'only on your own attempt');
  let r = ok(await kwame.rpc('save_progress', { p_attempt: T2, p_answers: { [q]: { option_id: RIGHT(i) } }, p_offline_seconds: 900 }));
  assert.equal(r.closed, false, 'the answer kept on the phone is not refused as late');
  assert.equal(r.added_seconds, 480, 'never more than the time since the server last heard from the phone');
  let row = (await db.query(`select offline_credit_seconds c, extract(epoch from deadline_at - now())::int left_s,
    (select count(*) from public.attempt_answers where attempt_id = $1) answers,
    (select count(*) from public.attempt_events where attempt_id = $1 and type = 'offline' and not counts) notes from public.assessment_attempts where id = $1`, [T2])).rows[0];
  assert.equal(row.c, 480); assert.ok(row.left_s > 290 && row.left_s <= 300, `about 5 minutes left (${row.left_s})`);
  assert.equal(Number(row.answers), 1); assert.equal(Number(row.notes), 1, 'the teacher sees it as a network issue, not a flag');
  // A second outage: only 2 of the 10 minutes are left.
  await db.query(`update public.assessment_attempts set last_seen_at = now() - interval '5 minutes', deadline_at = now() - interval '1 minute' where id = $1`, [T2]);
  r = ok(await kwame.rpc('save_progress', { p_attempt: T2, p_answers: {}, p_offline_seconds: 300 }));
  assert.equal(r.added_seconds, 120); assert.equal(r.credit_seconds, 600); assert.equal(r.closed, false);
  // The 10 minutes are used up: a later outage past the deadline is handed in as before.
  await db.query(`update public.assessment_attempts set last_seen_at = now() - interval '5 minutes', deadline_at = now() - interval '2 minutes' where id = $1`, [T2]);
  r = ok(await kwame.rpc('save_progress', { p_attempt: T2, p_answers: { [q]: { option_id: WRONG(i) } }, p_offline_seconds: 300 }));
  assert.equal(r.closed, true);
  // Contact lost only after the deadline: no credit.
  await db.query(`update public.assessment_attempts set status = 'in_progress', submitted_at = null, offline_credit_seconds = 0, last_seen_at = now() - interval '1 minute',
    deadline_at = now() - interval '2 minutes' where id = $1`, [T2]);
  r = ok(await kwame.rpc('save_progress', { p_attempt: T2, p_answers: { [q]: { option_id: WRONG(i) } }, p_offline_seconds: 60 }));
  assert.equal(r.closed, true);
  assert.equal((await db.query(`select offline_credit_seconds c from public.assessment_attempts where id = $1`, [T2])).rows[0].c, 0);
  const p = ok(await kwame.rpc('get_attempt', { p_attempt: T2 }));
  assert.equal(p.attempt.credit_seconds, 0);
});

test('"answer any 2": the best 2 theory marks count, out of the 2 highest-mark questions; section subtotals kept', async () => {
  await sw(true);
  const order = (await db.query(`select question_order from public.assessment_attempts where id = $1`, [T1])).rows[0].question_order;
  const answers = {};
  order.slice(0, 4).forEach((q, k) => { const i = OBJ.indexOf(q) + 1; answers[q] = { option_id: k < 3 ? RIGHT(i) : WRONG(i) }; });
  THEORY.forEach((q) => { answers[q] = { text: 'My answer.' }; });
  ok(await kofi.rpc('save_answers', { p_attempt: T1, p_answers: answers }));
  ok(await kofi.rpc('submit_attempt', { p_attempt: T1 }));
  for (const [q, m] of [[THEORY[0], 8], [THEORY[1], 3], [THEORY[2], 5]]) ok(await teacher.rpc('grade_answer', { p_attempt: T1, p_question: q, p_marks: m, p_feedback: null }));
  const r = (await db.query(`select score, max_score, percentage, pending_manual, section_scores from public.assessment_results where attempt_id = $1`, [T1])).rows[0];
  assert.deepEqual(r.section_scores, [{ section: 1, score: 3, max: 4 }, { section: 2, score: 13, max: 20 }], 'A: 3 of 4; B: 8 + 5 of 10 + 10');
  assert.deepEqual([Number(r.score), Number(r.max_score), Number(r.percentage), r.pending_manual], [16, 24, 66.67, false]);
});

test('results stay hidden until the release date, then open by themselves with the section subtotals', async () => {
  await sw(true);
  assert.equal(ok(await kofi.from('assessment_results').select('attempt_id').eq('attempt_id', T1)).length, 0, 'not before the date');
  let p = ok(await kofi.rpc('get_attempt', { p_attempt: T1 }));
  assert.equal(p.released, false); assert.equal(p.result, null);
  await db.query(`update public.assessments set results_release_at = now() - interval '1 minute' where id = $1`, [MOCK]);
  assert.equal(ok(await kofi.from('assessment_results').select('attempt_id').eq('attempt_id', T1)).length, 1);
  p = ok(await kofi.rpc('get_attempt', { p_attempt: T1 }));
  assert.equal(p.released, true);
  assert.deepEqual(p.result.sections, [{ section: 1, score: 3, max: 4 }, { section: 2, score: 13, max: 20 }]);
  assert.equal(ok(await kwame.from('assessment_results').select('attempt_id').eq('attempt_id', T1)).length, 0, 'a classmate never sees it');
  denied(await kwame.rpc('get_attempt', { p_attempt: T1 }), 'nor the attempt');
  assert.equal((await db.query(`select private.notify_closed_results() n`)).rows[0].n >= 1, true, 'students are told');
  ok(await admin.rpc('get_attempt', { p_attempt: T1 }), 'admins can open it');
});
