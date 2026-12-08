// Marking filters: assessment_results_overview and assignment_submissions_overview take p_show and p_sort.
// The default puts work waiting to be marked first, the longest waiting first. Filters narrow the page and its
// total; the summary counts still cover the whole quiz/assignment. Unknown values fall back to the default.
// A learner and another teacher are still refused.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createClient } from '@supabase/supabase-js';
import pg from 'pg';

const URL = process.env.SUPABASE_URL ?? 'http://127.0.0.1:54321';
const ANON = process.env.SUPABASE_ANON_KEY;
const DB_URL = process.env.DB_URL ?? 'postgresql://postgres:postgres@127.0.0.1:54322/postgres';
const mk = () => createClient(URL, ANON, { auth: { persistSession: false, autoRefreshToken: false } });
async function as(email) { const c = mk(); const { error } = await c.auth.signInWithPassword({ email, password: 'DevPassw0rd!' }); if (error) throw error; return c; }
const ok = (r) => { assert.ifError(r.error); return r.data; };
const students = (rows) => [...new Set(rows.map((r) => r.user_id))];

const CLASS = '00000000-0000-4000-c000-000000000010'; const CLASS_TEACHER = '00000000-0000-4000-a000-000000000006';
const KOFI = '00000000-0000-4000-a000-000000000007'; const KWAME = '00000000-0000-4000-a000-000000000003'; const EFUA = '00000000-0000-4000-a000-000000000004';
const SCHOOL = '00000000-0000-4000-b000-000000000001';
const QUIZ = '00000000-0000-4000-e1a0-000000000001'; const TASK = '00000000-0000-4000-e1a0-000000000002';
const K1 = '00000000-0000-4000-e1a0-0000000000a1'; const K2 = '00000000-0000-4000-e1a0-0000000000a2'; const W1 = '00000000-0000-4000-e1a0-0000000000b1';
let db, teacher, classTeacher, learner, owner;

before(async () => {
  db = new pg.Client({ connectionString: DB_URL }); await db.connect();
  await db.query(`insert into public.school_memberships (school_id, user_id, role, status) values ($1, $2, 'student', 'active'), ($1, $3, 'student', 'active') on conflict do nothing`, [SCHOOL, KWAME, EFUA]);
  await db.query(`insert into public.class_enrolments (class_id, user_id) values ($1, $2), ($1, $3) on conflict do nothing`, [CLASS, KWAME, EFUA]);
  await db.query(`insert into public.assessments (id, title, class_id, status, max_attempts, closes_at, results_visibility, created_by)
                  values ($1, 'Marking quiz', $2, 'published', 3, now() + interval '1 day', 'immediate', $3)`, [QUIZ, CLASS, CLASS_TEACHER]);
  // Kwame: one attempt waiting 4 hours (30%). Kofi: attempt 1 waiting 2 hours (50%), attempt 2 fully marked (80%). Efua: not started.
  await db.query(`insert into public.assessment_attempts (id, assessment_id, user_id, attempt_no, status, started_at, submitted_at) values
    ($4, $1, $3, 1, 'submitted', now() - interval '5 hours', now() - interval '4 hours'),
    ($5, $1, $2, 1, 'submitted', now() - interval '3 hours', now() - interval '2 hours'),
    ($6, $1, $2, 2, 'submitted', now() - interval '90 minutes', now() - interval '1 hour')`, [QUIZ, KOFI, KWAME, W1, K1, K2]);
  await db.query(`insert into public.assessment_results (attempt_id, assessment_id, user_id, score, max_score, percentage, passed, pending_manual) values
    ($1, $4, $5, 3, 10, 30, false, true), ($2, $4, $6, 5, 10, 50, false, true), ($3, $4, $6, 8, 10, 80, true, false)`, [W1, K1, K2, QUIZ, KWAME, KOFI]);
  await db.query(`insert into public.assignments (id, title, class_id, status, created_by) values ($1, 'Marking task', $2, 'published', $3)`, [TASK, CLASS, CLASS_TEACHER]);
  await db.query(`insert into public.assignment_submissions (assignment_id, user_id, status, text_response, submitted_at) values
    ($1, $2, 'submitted', 'Kofi answer', now() - interval '1 hour'), ($1, $3, 'submitted', 'Kwame answer', now() - interval '3 hours')`, [TASK, KOFI, KWAME]);
  [teacher, classTeacher, learner, owner] = await Promise.all(['teacher@profjero.test', 'schoolteacher@profjero.test', 'student@profjero.test', 'owner@profjero.test'].map(as));
});
after(async () => { await db.end(); });

const results = (args) => classTeacher.rpc('assessment_results_overview', { p_assessment: QUIZ, p_limit: 25, p_offset: 0, ...args });

test('quiz results: needs marking first (longest waiting first), then the filters and sorts', async () => {
  const def = ok(await results({}));
  assert.deepEqual(students(def), [KWAME, KOFI, EFUA], 'waiting longest first, then waiting, then the rest');
  const marking = ok(await results({ p_show: 'marking' }));
  assert.deepEqual(marking.map((r) => r.attempt_id), [W1, K1], 'only the attempts that need marking');
  assert.equal(Number(marking[0].total_count), 2, 'the total is for the filter');
  assert.equal(Number(marking[0].marking_count), 2); assert.equal(Number(marking[0].submitted_count), 3, 'the summary covers the whole quiz');
  // Paging the filtered list: one student a page.
  const p2 = ok(await results({ p_show: 'marking', p_limit: 1, p_offset: 1 }));
  assert.deepEqual(students(p2), [KOFI]);
  assert.deepEqual(students(ok(await results({ p_show: 'unfinished' }))), [EFUA]);
  const sub = ok(await results({ p_show: 'submitted' }));
  assert.equal(sub.length, 3); assert.equal(Number(sub[0].total_count), 2);
  assert.deepEqual(students(ok(await results({ p_sort: 'score_high' }))), [KOFI, KWAME, EFUA], 'best score, highest first; no score last');
  assert.deepEqual(students(ok(await results({ p_sort: 'score_low' }))), [KWAME, KOFI, EFUA]);
  const byName = ok(await results({ p_sort: 'name' }));
  const names = students(byName).map((id) => byName.find((r) => r.user_id === id).learner_name);
  assert.deepEqual(names, [...names].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)), 'A to Z');
  assert.deepEqual(students(ok(await results({ p_sort: 'latest' })))[0], KOFI, 'latest submission first');
  assert.deepEqual(students(ok(await results({ p_sort: 'drop table', p_show: '1=1' }))), [KWAME, KOFI, EFUA], 'unknown values use the default');
  // Without a page size everything still comes back (CSV export), in the default order.
  assert.equal(ok(await classTeacher.rpc('assessment_results_overview', { p_assessment: QUIZ })).length, 4);
  assert.ok((await teacher.rpc('assessment_results_overview', { p_assessment: QUIZ, p_show: 'marking' })).error, 'another teacher is refused');
  assert.ok((await learner.rpc('assessment_results_overview', { p_assessment: QUIZ, p_show: 'marking' })).error, 'a learner is refused');
  assert.equal(ok(await owner.rpc('assessment_results_overview', { p_assessment: QUIZ, p_show: 'marking' })).length, 2, 'an admin can read them');
});

test('assignment submissions: to mark first (longest waiting first), filters and sorts', async () => {
  const subs = (args) => classTeacher.rpc('assignment_submissions_overview', { p_assignment: TASK, p_limit: 25, p_offset: 0, ...args });
  assert.deepEqual(ok(await subs({})).map((r) => r.user_id), [KWAME, KOFI, EFUA]);
  const toMark = ok(await subs({ p_show: 'to_mark' }));
  assert.deepEqual(toMark.map((r) => r.user_id), [KWAME, KOFI]); assert.equal(Number(toMark[0].total_count), 2);
  assert.equal(Number(toMark[0].missing_count), 1, 'the counts cover every student');
  assert.deepEqual(ok(await subs({ p_show: 'missing' })).map((r) => r.user_id), [EFUA]);
  assert.equal(ok(await subs({ p_show: 'graded' })).length, 0);
  assert.deepEqual(ok(await subs({ p_sort: 'latest' })).map((r) => r.user_id), [KOFI, KWAME, EFUA]);
  assert.ok((await teacher.rpc('assignment_submissions_overview', { p_assignment: TASK, p_show: 'to_mark' })).error, 'another teacher is refused');
  assert.ok((await learner.rpc('assignment_submissions_overview', { p_assignment: TASK, p_show: 'to_mark' })).error, 'a learner is refused');
});
