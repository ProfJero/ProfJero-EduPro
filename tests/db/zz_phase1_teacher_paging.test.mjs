// 1.9b Paging for teacher lists: my_students, assessment_results_overview and assignment_submissions_overview
// return one page with the total for the search; quiz results are paged by student (a student's attempts stay
// together); the summary counts cover the whole list on every page; without a page size everything comes back
// (CSV export). A learner and another teacher cannot read them.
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

const CLASS = '00000000-0000-4000-c000-000000000010'; const CLASS_TEACHER = '00000000-0000-4000-a000-000000000006';
const KOFI = '00000000-0000-4000-a000-000000000007'; const KWAME = '00000000-0000-4000-a000-000000000003'; const EFUA = '00000000-0000-4000-a000-000000000004';
const SCHOOL = '00000000-0000-4000-b000-000000000001';
const QUIZ = '00000000-0000-4000-e19b-000000000001'; const TASK = '00000000-0000-4000-e19b-000000000002';
let db, teacher, classTeacher, learner, owner;

before(async () => {
  db = new pg.Client({ connectionString: DB_URL }); await db.connect();
  await db.query(`insert into public.school_memberships (school_id, user_id, role, status) values ($1, $2, 'student', 'active'), ($1, $3, 'student', 'active') on conflict do nothing`, [SCHOOL, KWAME, EFUA]);
  await db.query(`insert into public.class_enrolments (class_id, user_id) values ($1, $2), ($1, $3) on conflict do nothing`, [CLASS, KWAME, EFUA]);
  await db.query(`insert into public.assessments (id, title, class_id, status, max_attempts, closes_at, results_visibility, created_by)
                  values ($1, 'Paging quiz', $2, 'published', 3, now() + interval '1 day', 'immediate', $3)`, [QUIZ, CLASS, CLASS_TEACHER]);
  // Kofi: two submitted attempts. Kwame: one submitted. Efua: not started.
  await db.query(`insert into public.assessment_attempts (assessment_id, user_id, attempt_no, status, started_at, submitted_at) values
    ($1, $2, 1, 'submitted', now() - interval '3 hours', now() - interval '2 hours'),
    ($1, $2, 2, 'submitted', now() - interval '90 minutes', now() - interval '1 hour'),
    ($1, $3, 1, 'submitted', now() - interval '5 hours', now() - interval '4 hours')`, [QUIZ, KOFI, KWAME]);
  await db.query(`insert into public.assignments (id, title, class_id, status, created_by) values ($1, 'Paging task', $2, 'published', $3)`, [TASK, CLASS, CLASS_TEACHER]);
  await db.query(`insert into public.assignment_submissions (assignment_id, user_id, status, text_response, submitted_at) values ($1, $2, 'submitted', 'My answer', now())`, [TASK, KOFI]);
  [teacher, classTeacher, learner, owner] = await Promise.all(['teacher@profjero.test', 'schoolteacher@profjero.test', 'student@profjero.test', 'owner@profjero.test'].map(as));
});
after(async () => { await db.end(); });

test('my_students: pages with a total, search on the server, nothing for a learner', async () => {
  const all = ok(await classTeacher.rpc('my_students'));
  assert.ok(all.length >= 3, 'the class teacher sees the class');
  assert.equal(Number(all[0].total_count), all.length);
  const p1 = ok(await classTeacher.rpc('my_students', { p_limit: 2, p_offset: 0 }));
  const p2 = ok(await classTeacher.rpc('my_students', { p_limit: 2, p_offset: 2 }));
  assert.equal(p1.length, 2); assert.equal(Number(p2[0].total_count), all.length);
  assert.equal(new Set([...p1, ...p2].map((r) => r.user_id)).size, p1.length + p2.length, 'pages do not overlap');
  // Search by part of the name the list shows (other tests may have changed it), in another case.
  const name = all.find((r) => r.user_id === KOFI).name;
  const hit = ok(await classTeacher.rpc('my_students', { p_search: name.slice(1, -1).toUpperCase() }));
  assert.ok(hit.some((r) => r.user_id === KOFI)); assert.equal(Number(hit[0].total_count), hit.length);
  assert.ok(hit.length < all.length, 'the search narrows the list');
  assert.equal(ok(await classTeacher.rpc('my_students', { p_search: '%' })).length, 0, 'a % is searched for literally');
  assert.equal(ok(await learner.rpc('my_students')).length, 0, 'a learner sees no students');
});

test('quiz results: paged by student, attempts kept together, summary the same on every page', async () => {
  const all = ok(await classTeacher.rpc('assessment_results_overview', { p_assessment: QUIZ }));
  assert.equal(all.length, 4, 'three attempts and one not-started row');
  assert.equal(Number(all[0].total_count), 3, 'three students');
  const pages = [];
  for (let i = 0; i < 3; i++) pages.push(ok(await classTeacher.rpc('assessment_results_overview', { p_assessment: QUIZ, p_limit: 1, p_offset: i })));
  assert.deepEqual(pages.map((p) => new Set(p.map((r) => r.user_id)).size), [1, 1, 1], 'one student a page');
  assert.equal(pages.flat().length, 4, 'every row is on some page');
  const kofi = pages.find((p) => p[0].user_id === KOFI);
  assert.deepEqual(kofi.map((r) => r.attempt_no), [2, 1], "Kofi's two attempts are on one page, latest first");
  assert.equal(pages[0][0].user_id, EFUA, 'students who have not finished come first');
  for (const p of pages) {
    assert.equal(Number(p[0].submitted_count), 3); assert.equal(Number(p[0].marking_count), 0); assert.equal(Number(p[0].total_count), 3);
  }
  const hit = ok(await classTeacher.rpc('assessment_results_overview', { p_assessment: QUIZ, p_limit: 25, p_offset: 0, p_search: 'Kwame' }));
  assert.deepEqual([...new Set(hit.map((r) => r.user_id))], [KWAME]);
  assert.equal(Number(hit[0].submitted_count), 3, 'the summary covers the whole quiz, not the search');
  assert.ok((await teacher.rpc('assessment_results_overview', { p_assessment: QUIZ, p_limit: 25 })).error, 'another teacher is refused');
  assert.ok((await learner.rpc('assessment_results_overview', { p_assessment: QUIZ, p_limit: 25 })).error, 'a learner is refused');
  assert.equal(ok(await owner.rpc('assessment_results_overview', { p_assessment: QUIZ, p_limit: 25 })).length, 4, 'an admin can read them');
});

test('assignment submissions: one page, total and counts over every student', async () => {
  const all = ok(await classTeacher.rpc('assignment_submissions_overview', { p_assignment: TASK }));
  assert.equal(all.length, 3);
  const p1 = ok(await classTeacher.rpc('assignment_submissions_overview', { p_assignment: TASK, p_limit: 1, p_offset: 0 }));
  const p3 = ok(await classTeacher.rpc('assignment_submissions_overview', { p_assignment: TASK, p_limit: 1, p_offset: 2 }));
  assert.equal(p1.length, 1); assert.equal(p1[0].user_id, KOFI, 'work to mark comes first');
  for (const r of [p1[0], p3[0]]) {
    assert.equal(Number(r.total_count), 3); assert.equal(Number(r.submitted_count), 1); assert.equal(Number(r.missing_count), 2);
  }
  const hit = ok(await classTeacher.rpc('assignment_submissions_overview', { p_assignment: TASK, p_limit: 25, p_search: 'efua' }));
  assert.deepEqual(hit.map((r) => r.user_id), [EFUA]); assert.equal(Number(hit[0].total_count), 1); assert.equal(Number(hit[0].missing_count), 2);
  assert.ok((await teacher.rpc('assignment_submissions_overview', { p_assignment: TASK, p_limit: 25 })).error, 'another teacher is refused');
  assert.ok((await learner.rpc('assignment_submissions_overview', { p_assignment: TASK, p_limit: 25 })).error, 'a learner is refused');
});
