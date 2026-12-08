// 1.8e Quiz pages: the page size is a teacher setting (1, 5, 10 or all), sent to the student's phone only
// while features.quiz_pages is on, never for one-question-at-a-time attempts, and kept by Duplicate.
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
const QUIZ = '00000000-0000-4000-e1e0-000000000001'; const BANK = '00000000-0000-4000-e1e0-000000000002';
const Q = '00000000-0000-4000-e1e0-000000000011';
let db, owner, student, teacher, other;

before(async () => {
  db = new pg.Client({ connectionString: DB_URL }); await db.connect();
  await db.query(`insert into public.question_banks (id, title, owner_id) values ($1, 'Pages bank', $2)`, [BANK, CLASS_TEACHER]);
  await db.query(`insert into public.questions (id, bank_id, type, prompt, marks) values ($1, $2, 'short_answer', 'Q', 1)`, [Q, BANK]);
  await db.query(`insert into public.assessments (id, title, class_id, status, max_attempts, results_visibility, created_by)
                  values ($1, 'Pages quiz', $2, 'published', 20, 'manual', $3)`, [QUIZ, CLASS, CLASS_TEACHER]);
  await db.query(`insert into public.assessment_questions (assessment_id, question_id, position) values ($1, $2, 0)`, [QUIZ, Q]);
  [owner, student, teacher, other] = await Promise.all(['owner@profjero.test', 'student@profjero.test', 'schoolteacher@profjero.test', 'teacher@profjero.test'].map(as));
});
after(async () => {
  for (const k of ['quiz_pages', 'quiz_integrity', 'teacher_tools']) await db.query(`update public.platform_settings set value = 'false' where key = $1`, [`features.${k}`]);
  await db.end();
});
const setSwitch = async (k, on) => ok(await owner.from('platform_settings').update({ value: on }).eq('key', `features.${k}`));
async function fresh() {
  await db.query(`update public.assessment_attempts set status = 'submitted', submitted_at = now() where assessment_id = $1 and status = 'in_progress'`, [QUIZ]);
  return ok(await student.rpc('start_attempt', { p_assessment: QUIZ }));
}

test('the teacher sets 1, 5, 10 or all; default 5; others cannot change it', async () => {
  const { rows: [a] } = await db.query(`select questions_per_page from public.assessments where id = $1`, [QUIZ]);
  assert.equal(a.questions_per_page, 5);
  denied(await teacher.from('assessments').update({ questions_per_page: 3 }).eq('id', QUIZ), 'only 1, 5, 10 or all');
  ok(await teacher.from('assessments').update({ questions_per_page: 10 }).eq('id', QUIZ));
  await other.from('assessments').update({ questions_per_page: 1 }).eq('id', QUIZ);
  await student.from('assessments').update({ questions_per_page: 1 }).eq('id', QUIZ);
  const { rows: [b] } = await db.query(`select questions_per_page from public.assessments where id = $1`, [QUIZ]);
  assert.equal(b.questions_per_page, 10, 'another teacher and a learner cannot change it');
});

test('the phone gets the page size only while the switch is on, and never in one-at-a-time mode', async () => {
  let id = await fresh();
  let p = ok(await student.rpc('get_attempt', { p_attempt: id }));
  assert.equal(p.assessment.questions_per_page, undefined, 'switched off: unchanged screen');
  await setSwitch('quiz_pages', true);
  p = ok(await student.rpc('get_attempt', { p_attempt: id }));
  assert.equal(p.assessment.questions_per_page, 10);
  await setSwitch('quiz_integrity', true);
  ok(await teacher.from('assessments').update({ integrity: { delivery: 'one_at_a_time' } }).eq('id', QUIZ));
  id = await fresh();
  p = ok(await student.rpc('get_attempt', { p_attempt: id }));
  assert.equal(p.delivery.mode, 'one_at_a_time', 'one at a time stays as built (the screen ignores the page size)');
  ok(await teacher.from('assessments').update({ integrity: {} }).eq('id', QUIZ));
});

test('Duplicate keeps the page size', async () => {
  await setSwitch('teacher_tools', true);
  const copy = ok(await teacher.rpc('duplicate_assessment', { p_assessment: QUIZ, p_class: CLASS }));
  const { rows: [c] } = await db.query(`select questions_per_page from public.assessments where id = $1`, [copy]);
  assert.equal(c.questions_per_page, 10);
});
