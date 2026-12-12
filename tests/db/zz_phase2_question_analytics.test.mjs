// Phase 2.5 · Teacher question analytics (features.question_analytics). Per question: answered, right, blank, and
// for choice questions who picked each option. First or best attempt per student; "not counted", void and running
// attempts are left out. Only people who manage the assessment can see it; learners never can.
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
const KOFI = '00000000-0000-4000-a000-000000000007'; // student@ · Kofi Appiah
const KWAME = '00000000-0000-4000-a000-000000000003'; // learner@ · Kwame Owusu
const EFUA = '00000000-0000-4000-a000-000000000004'; // learner2@ · still taking it
const TEACHER = '00000000-0000-4000-a000-000000000006'; // schoolteacher@ · the class teacher
const id = (k, i) => `00000000-0000-4000-${k}-0000000025${String(i).padStart(2, '0')}`;
const BANK = id('e000', 0);
const Q = [1, 2, 3, 4].map((i) => id('e100', i)); // Q1–Q3 multiple choice, Q4 essay (4 marks)
const OPT = (q, o) => id(`e2${o}0`, q); // o: 0 = A (right), 1 = B, 2 = C
const QUIZ = id('e300', 1);
const T = (i) => id('e400', i);
const pick = (q, o) => ({ option_id: OPT(q, o) });

let db, kofi, teacher, other, admin, anon, NAME; // NAME: display names as shown (earlier files may set a nickname)
const sw = (on) => db.query(`update public.platform_settings set value = $1::jsonb where key = 'features.question_analytics'`, [JSON.stringify(on)]);
const byId = (data) => Object.fromEntries(data.questions.map((q) => [q.id, q]));
const opt = (q, o) => q.options.find((x) => x.id === OPT(Q.indexOf(q.id) + 1, o));

before(async () => {
  db = new pg.Client({ connectionString: DB_URL }); await db.connect();
  for (const u of [KWAME, EFUA]) {
    await db.query(`insert into public.school_memberships (school_id, user_id, role) values ($1, $2, 'student') on conflict do nothing`, [SCHOOL, u]);
    await db.query(`insert into public.class_enrolments (class_id, user_id, status) values ($1, $2, 'active') on conflict (class_id, user_id) do update set status = 'active'`, [CLASS, u]);
  }
  await db.query(`insert into public.question_banks (id, title, owner_id, school_id) values ($1, 'Analytics bank', $2, $3) on conflict do nothing`, [BANK, TEACHER, SCHOOL]);
  for (let i = 1; i <= 3; i++) {
    await db.query(`insert into public.questions (id, bank_id, type, prompt) values ($1, $2, 'multiple_choice', $3) on conflict do nothing`, [Q[i - 1], BANK, `Analytics question ${i}?`]);
    await db.query(`insert into public.question_options (id, question_id, label, position) values ($1, $4, 'A', 0), ($2, $4, 'B', 1), ($3, $4, 'C', 2) on conflict do nothing`, [OPT(i, 0), OPT(i, 1), OPT(i, 2), Q[i - 1]]);
    await db.query(`insert into public.question_answer_keys (question_id, answer) values ($1, $2) on conflict do nothing`, [Q[i - 1], { correct: [OPT(i, 0)] }]);
  }
  await db.query(`insert into public.questions (id, bank_id, type, prompt, marks) values ($1, $2, 'essay', 'Explain.', 4) on conflict do nothing`, [Q[3], BANK]);
  await db.query(`insert into public.assessments (id, title, kind, class_id, created_by, status, closes_at, results_visibility, max_attempts)
    values ($1, 'Analytics quiz', 'quiz', $2, $3, 'published', now() + interval '1 hour', 'immediate', 3)`, [QUIZ, CLASS, TEACHER]);
  for (const [i, q] of Q.entries()) await db.query(`insert into public.assessment_questions (assessment_id, question_id, position) values ($1, $2, $3)`, [QUIZ, q, i]);
  const attempt = (tid, user, no, status, extra = '') => db.query(
    `insert into public.assessment_attempts (id, assessment_id, user_id, attempt_no, status, submitted_at, question_order${extra ? ', not_counted' : ''})
     values ($1, $2, $3, $4, $5, case when $5 = 'in_progress' then null else now() end, $6${extra ? ', true' : ''})`, [tid, QUIZ, user, no, status, Q]);
  const ans = (tid, q, response, right, marks = null, manual = false) => db.query(
    `insert into public.attempt_answers (attempt_id, question_id, response, is_correct, awarded_marks, needs_manual) values ($1, $2, $3, $4, $5, $6)`, [tid, q, response, right, marks, manual]);
  const result = (tid, user, pct) => db.query(`insert into public.assessment_results (attempt_id, assessment_id, user_id, score, max_score, percentage) values ($1, $2, $3, $4, 7, $4 * 100.0 / 7)`, [tid, QUIZ, user, pct]);
  // Kofi, attempt 1: Q1 B (wrong), Q2 A (right), Q3 left blank, essay marked 2 of 4.
  await attempt(T(1), KOFI, 1, 'graded');
  await ans(T(1), Q[0], pick(1, 1), false, 0); await ans(T(1), Q[1], pick(2, 0), true, 1); await ans(T(1), Q[2], {}, false, 0);
  await ans(T(1), Q[3], { text: 'Because.' }, false, 2, true); await result(T(1), KOFI, 3);
  // Kofi, attempt 2: all three right, essay left blank.
  await attempt(T(2), KOFI, 2, 'graded');
  await ans(T(2), Q[0], pick(1, 0), true, 1); await ans(T(2), Q[1], pick(2, 0), true, 1); await ans(T(2), Q[2], pick(3, 0), true, 1); await result(T(2), KOFI, 3.5);
  // Kwame, attempt 1: not counted (chose C). Attempt 2: Q1 B, Q2 B (wrong), Q3 A (right), essay not marked yet.
  await attempt(T(3), KWAME, 1, 'graded', 'not counted'); await ans(T(3), Q[0], pick(1, 2), false, 0);
  await attempt(T(4), KWAME, 2, 'submitted');
  await ans(T(4), Q[0], pick(1, 1), false, 0); await ans(T(4), Q[1], pick(2, 1), false, 0); await ans(T(4), Q[2], pick(3, 0), true, 1);
  await ans(T(4), Q[3], { text: 'Hmm.' }, null, null, true); await result(T(4), KWAME, 1);
  // Efua is still taking it: left out.
  await attempt(T(5), EFUA, 1, 'in_progress'); await ans(T(5), Q[0], pick(1, 2), false, 0);
  [kofi, teacher, other, admin] = await Promise.all(['student@profjero.test', 'schoolteacher@profjero.test', 'teacher@profjero.test', 'owner@profjero.test'].map(as));
  anon = mk();
  NAME = Object.fromEntries((await db.query(`select u, private.display_name(u) n from unnest($1::uuid[]) u`, [[KOFI, KWAME]])).rows.map((r) => [r.u, r.n]));
});
after(async () => { await sw(false); await db.query(`delete from public.assessments where id = $1`, [QUIZ]); await db.end(); }); // later files (Revise) must not collect this quiz

test('switched off: nobody gets analytics', async () => {
  await sw(false);
  denied(await teacher.rpc('question_analytics', { p_assessment: QUIZ }));
  denied(await admin.rpc('question_analytics', { p_assessment: QUIZ }));
});

test('who can see it: the class teacher and admins; never a learner, another teacher or a visitor', async () => {
  await sw(true);
  ok(await teacher.rpc('question_analytics', { p_assessment: QUIZ }));
  ok(await admin.rpc('question_analytics', { p_assessment: QUIZ }));
  denied(await kofi.rpc('question_analytics', { p_assessment: QUIZ }), 'a learner who took it');
  denied(await other.rpc('question_analytics', { p_assessment: QUIZ }), 'a teacher from elsewhere');
  denied(await anon.rpc('question_analytics', { p_assessment: QUIZ }), 'signed out');
});

test('first attempt: counts, blanks, option choices with names; not counted and running attempts left out', async () => {
  await sw(true);
  const d = ok(await teacher.rpc('question_analytics', { p_assessment: QUIZ }));
  assert.equal(d.mode, 'first'); assert.equal(d.students, 2, 'Kofi and Kwame; Efua is still taking it');
  const q = byId(d);
  const q1 = q[Q[0]];
  assert.deepEqual([q1.answered, q1.correct, q1.blank, q1.pct], [2, 0, 0, 0]);
  assert.deepEqual(opt(q1, 1).names, [NAME[KOFI], NAME[KWAME]].sort()); assert.equal(opt(q1, 1).correct, false);
  assert.equal(opt(q1, 0).count, 0); assert.equal(opt(q1, 0).correct, true);
  assert.equal(opt(q1, 2).count, 0, 'the not-counted attempt and the running one are left out');
  assert.equal(q[Q[1]].pct, 50);
  assert.deepEqual([q[Q[2]].answered, q[Q[2]].blank, q[Q[2]].pct], [1, 1, 100], 'a blank answer does not make it look hard');
  const essay = q[Q[3]];
  assert.equal(essay.manual, true); assert.equal(essay.options, null);
  assert.deepEqual([essay.answered, essay.to_mark, essay.avg_mark_pct], [2, 1, 50], 'average of the answers marked so far');
  assert.equal(q[Q[0]].auto, true); assert.equal(essay.auto, false, 'only computer-marked questions can go into a challenge');
  assert.deepEqual(d.classes.map((c) => c.id), [CLASS]);
  assert.equal(d.closed_for_all, false);
});

test('best attempt: each student’s highest score', async () => {
  await sw(true);
  const d = ok(await teacher.rpc('question_analytics', { p_assessment: QUIZ, p_mode: 'best' }));
  assert.equal(d.mode, 'best'); assert.equal(d.students, 2);
  const q1 = byId(d)[Q[0]];
  assert.equal(q1.pct, 50);
  assert.deepEqual(opt(q1, 0).names, [NAME[KOFI]]); assert.deepEqual(opt(q1, 1).names, [NAME[KWAME]]);
  assert.equal(byId(d)[Q[3]].blank, 1, 'Kofi left the essay blank on his best attempt');
});

test('closed for everyone only after the close time, extended deadlines and running attempts', async () => {
  await sw(true);
  await db.query(`update public.assessments set closes_at = now() - interval '1 minute' where id = $1`, [QUIZ]);
  let d = ok(await teacher.rpc('question_analytics', { p_assessment: QUIZ }));
  assert.equal(d.closed_for_all, false, 'Efua is still taking it');
  await db.query(`update public.assessment_attempts set status = 'submitted', submitted_at = now() where id = $1`, [T(5)]);
  d = ok(await teacher.rpc('question_analytics', { p_assessment: QUIZ }));
  assert.equal(d.closed_for_all, true);
  assert.equal(d.students, 3, 'Efua now counts');
});
