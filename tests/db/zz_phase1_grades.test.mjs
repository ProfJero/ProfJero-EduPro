// 1.1 Grade history: own released results only, class average only with 5+ marks, 20 at a time.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createClient } from '@supabase/supabase-js';
import pg from 'pg';

const URL = process.env.SUPABASE_URL ?? 'http://127.0.0.1:54321';
const ANON = process.env.SUPABASE_ANON_KEY;
const DB_URL = process.env.DB_URL ?? 'postgresql://postgres:postgres@127.0.0.1:54322/postgres';
const mk = () => createClient(URL, ANON, { auth: { persistSession: false, autoRefreshToken: false } });
async function as(email) { const c = mk(); const { error } = await c.auth.signInWithPassword({ email, password: 'DevPassw0rd!' }); if (error) throw error; return c; }

const U = (n) => `00000000-0000-4000-a000-00000000000${n}`;
const STUDENT = U(7); const TEACHER = U(2);
const COURSE = '00000000-0000-4000-d000-000000000001'; const CLASS = '00000000-0000-4000-c000-000000000010';
const A1 = '00000000-0000-4000-e110-000000000001'; // released, 7 learners → average shown
const A2 = '00000000-0000-4000-e110-000000000002'; // not released → hidden
const A3 = '00000000-0000-4000-e110-000000000003'; // released, 3 learners → no average
const SHEET = '00000000-0000-4000-e110-000000000004'; const DRAFT = '00000000-0000-4000-e110-000000000005';
const ASG = '00000000-0000-4000-e110-000000000006';

const MINE = new Set([A1, A2, A3, SHEET, DRAFT, ASG]); // other test files add rows of their own
const only = (rows) => rows.filter((r) => MINE.has(r.item_id));
let db, owner, student, other, teacher, anon;
const hist = async (c, args = {}) => c.rpc('my_grade_history', args);
const day = (n) => new Date(Date.UTC(2026, 10, n, 9)).toISOString();

before(async () => {
  db = new pg.Client({ connectionString: DB_URL }); await db.connect();
  await db.query("begin"); await db.query("set local session_replication_role = replica"); // plain rows, no triggers
  const assess = (id, title, visibility) => db.query(
    `insert into public.assessments (id, title, course_id, status, results_visibility, max_attempts, created_by) values ($1, $2, $3, 'published', $4, 3, $5)`,
    [id, title, COURSE, visibility, TEACHER]);
  await assess(A1, 'History quiz A1', 'immediate'); await assess(A2, 'History quiz A2 hidden', 'manual'); await assess(A3, 'History quiz A3 small', 'immediate');
  const result = async (a, user, no, pct, when) => {
    const { rows: [t] } = await db.query(`insert into public.assessment_attempts (assessment_id, user_id, attempt_no, status, submitted_at) values ($1, $2, $3, 'graded', $4) returning id`, [a, user, no, when]);
    await db.query(`insert into public.assessment_results (attempt_id, assessment_id, user_id, score, max_score, percentage, passed, graded_at) values ($1, $2, $3, $4::numeric, 30, $5::numeric, $5::numeric >= 50, $6::timestamptz)`,
      [t.id, a, user, (pct * 30) / 100, pct, when]);
  };
  // A1: the student's best of two attempts is 80; six others score 50..100 → average of best = (80+50+60+70+90+100+40)/7
  await result(A1, STUDENT, 1, 40, day(1)); await result(A1, STUDENT, 2, 80, day(2));
  for (const [i, p] of [[1, 50], [2, 60], [3, 70], [4, 90], [5, 100], [9, 40]]) await result(A1, U(i), 1, p, day(2));
  await result(A2, STUDENT, 1, 90, day(3));
  await result(A3, STUDENT, 1, 60, day(4)); await result(A3, U(3), 1, 20, day(4)); await result(A3, U(4), 1, 30, day(4));
  // Score sheets: one released (stats on, but only 1 mark → no average), one draft (hidden).
  await db.query(`insert into public.score_sheets (id, class_id, title, max_score, status, show_class_stats, released_at, created_by) values
    ($1, $3, 'Mid-term exam', 50, 'released', true, $4, $5), ($2, $3, 'Draft test', 50, 'draft', true, null, $5)`, [SHEET, DRAFT, CLASS, day(5), TEACHER]);
  await db.query(`insert into public.score_entries (sheet_id, user_id, score) values ($1, $3, 35), ($2, $3, 10)`, [SHEET, DRAFT, STUDENT]);
  // Assignment: released grade 15/20.
  await db.query(`insert into public.assignments (id, title, class_id, max_marks, status, created_by) values ($1, 'Essay', $2, 20, 'published', $3)`, [ASG, CLASS, TEACHER]);
  const { rows: [sb] } = await db.query(`insert into public.assignment_submissions (assignment_id, user_id, status) values ($1, $2, 'graded') returning id`, [ASG, STUDENT]);
  await db.query(`insert into public.submission_grades (submission_id, score, released, graded_by, graded_at) values ($1, 15, true, $2, $3)`, [sb.id, TEACHER, day(6)]);
  await db.query('commit');
  [owner, student, other, teacher] = await Promise.all(['owner@profjero.test', 'student@profjero.test', 'otherstudent@profjero.test', 'teacher@profjero.test'].map(as));
  anon = mk();
});
after(async () => {
  await db.query('rollback').catch(() => undefined);
  await db.query(`update public.platform_settings set value = 'false' where key = 'features.grade_history'`);
  await db.end();
});

test('grade history is off by default: learners get nothing, signed-out callers are refused', async () => {
  const flag = (await anon.from('platform_settings').select('value').eq('key', 'features.grade_history').single()).data?.value;
  assert.equal(flag, false, 'switch off by default');
  const r = await hist(student); assert.ifError(r.error); assert.equal(r.data.length, 0, 'no rows while the switch is off');
  assert.ok((await hist(anon)).error, 'signed-out callers are refused');
  assert.ifError((await hist(owner)).error, 'admins can preview');
});

test('learner sees only their own released results, newest first, with safe class averages', async () => {
  assert.ifError((await owner.from('platform_settings').update({ value: true }).eq('key', 'features.grade_history')).error);
  const res = await hist(student); assert.ifError(res.error); const data = only(res.data);
  assert.deepEqual(data.map((r) => r.title), ['Essay', 'Mid-term exam', 'History quiz A3 small', 'History quiz A1'], 'released only, newest first');
  const a1 = data.find((r) => r.item_id === A1);
  assert.equal(Number(a1.pct), 80, 'best attempt');
  assert.deepEqual(a1.attempts.map((t) => [t.no, Number(t.pct)]), [[1, 40], [2, 80]], 'both attempts listed for the “2 attempts” note');
  assert.equal(data.find((r) => r.item_id === SHEET).attempts, null, 'only quizzes have attempts');
  assert.equal(Number(a1.class_average), Math.round(((80 + 50 + 60 + 70 + 90 + 100 + 40) / 7) * 10) / 10, 'average of each learner’s best');
  assert.equal(data.find((r) => r.item_id === A3).class_average, null, 'fewer than 5 marks: no average');
  assert.equal(data.find((r) => r.item_id === SHEET).class_average, null, 'score sheet with 1 mark: no average');
  assert.equal(Number(data.find((r) => r.item_id === SHEET).pct), 70);
  assert.equal(Number(data.find((r) => r.item_id === ASG).pct), 75);
  assert.ok(!data.some((r) => r.item_id === A2 || r.item_id === DRAFT), 'unreleased results stay hidden');

  const o = await hist(other); assert.ifError(o.error); o.data = only(o.data);
  assert.ok(o.data.length === 1 && o.data.every((r) => r.item_id === A1), 'another learner sees only their own A1 result');
  assert.equal(Number(o.data[0].pct), 40, 'and their own score, not the student’s');
  const t = await hist(teacher); assert.ifError(t.error); t.data = only(t.data); assert.ok(t.data.length === 1 && Number(t.data[0].pct) === 60, 'teacher sees only their own A1 mark');
  const ad = await hist(owner); assert.ifError(ad.error); ad.data = only(ad.data); assert.ok(ad.data.length === 1 && ad.data.every((r) => r.item_id === A1 && Number(r.pct) === 50), 'admin gets only their own row');
});

test('pages of N rows neither repeat nor skip', async () => {
  const all = (await hist(student)).data.map((r) => r.row_key);
  const seen = []; let cursor = {};
  for (let i = 0; i < 20; i++) {
    const page = (await hist(student, { p_limit: 3, ...cursor })).data;
    seen.push(...page.map((r) => r.row_key));
    if (page.length < 3) break;
    cursor = { p_before: page.at(-1).graded_at, p_before_key: page.at(-1).row_key };
  }
  assert.deepEqual(seen, all, 'pages of 3 add up to the full list, in order');
  assert.equal((await hist(student, { p_limit: 500 })).data.length, all.length, 'page size is capped, not an error');
});
