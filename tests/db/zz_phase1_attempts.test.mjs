// 1.7 Extra attempts: grants (who can give and read them), allowances when starting, "not counted",
// and closing stuck attempts. Learner, the class's teacher, another teacher, and an admin.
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

const STUDENT = '00000000-0000-4000-a000-000000000007'; const OTHER = '00000000-0000-4000-a000-000000000009';
const CLASS_TEACHER = '00000000-0000-4000-a000-000000000006'; const CLASS = '00000000-0000-4000-c000-000000000010';
const QUIZ = '00000000-0000-4000-e170-000000000001'; const QUESTION = '00000000-0000-4000-e170-000000000002';
let db, owner, student, other, teacher, outsider;

before(async () => {
  db = new pg.Client({ connectionString: DB_URL }); await db.connect();
  await db.query(`insert into public.question_banks (id, title, owner_id) values ('00000000-0000-4000-e170-000000000003', 'CPU bank', $1)`, [CLASS_TEACHER]);
  await db.query(`insert into public.questions (id, bank_id, type, prompt, marks) values ($1, '00000000-0000-4000-e170-000000000003', 'short_answer', 'What is 45 + 35?', 1)`, [QUESTION]);
  await db.query(`insert into public.question_answer_keys (question_id, answer) values ($1, '{"accepted": ["80"]}')`, [QUESTION]);
  await db.query(`insert into public.assessments (id, title, class_id, status, max_attempts, duration_minutes, closes_at, results_visibility, created_by)
                  values ($1, 'CPU quiz', $2, 'published', 1, 10, now() + interval '1 day', 'immediate', $3)`, [QUIZ, CLASS, CLASS_TEACHER]);
  await db.query(`insert into public.assessment_questions (assessment_id, question_id) values ($1, $2)`, [QUIZ, QUESTION]);
  [owner, student, other, teacher, outsider] = await Promise.all(['owner@profjero.test', 'student@profjero.test', 'otherstudent@profjero.test', 'schoolteacher@profjero.test', 'teacher@profjero.test'].map(as));
});
after(async () => {
  await db.query(`update public.platform_settings set value = 'false' where key = 'features.extra_attempts'`);
  await db.end();
});

const grant = (c, args) => c.rpc('grant_attempts', { p_assessment: QUIZ, p_learners: [STUDENT], p_reason: 'Network dropped during quiz', ...args });
async function takeQuiz(answer = '80') {
  const id = ok(await student.rpc('start_attempt', { p_assessment: QUIZ }), 'start');
  ok(await student.rpc('save_answer', { p_attempt: id, p_question: QUESTION, p_response: { text: answer } }));
  return id;
}

test('switched off: nobody but an admin can grant; learners and other teachers never can', async () => {
  denied(await grant(teacher), 'switch off → class teacher refused');
  ok(await owner.from('platform_settings').update({ value: true }).eq('key', 'features.extra_attempts'));
  denied(await grant(student), 'learner cannot grant');
  denied(await grant(outsider), 'another class’s teacher cannot grant');
  denied(await student.from('attempt_grants').insert({ assessment_id: QUIZ, learner_id: STUDENT, reason: 'sneaky', granted_by: STUDENT }), 'no direct inserts');
  denied(await teacher.from('attempt_grants').insert({ assessment_id: QUIZ, learner_id: STUDENT, reason: 'direct', granted_by: CLASS_TEACHER }), 'teachers also go through grant_attempts');
});

test('one attempt used → refused; a grant with "don’t count" gives another and removes the broken score', async () => {
  const first = await takeQuiz('81'); // wrong answer: 0%
  ok(await student.rpc('submit_attempt', { p_attempt: first }));
  denied(await student.rpc('start_attempt', { p_assessment: QUIZ }), 'only 1 attempt allowed');

  denied(await grant(teacher, { p_reason: '' }), 'reason required');
  denied(await grant(teacher, { p_extra: 4 }), '1 to 3 extra attempts');
  denied(await grant(teacher, { p_learners: ['00000000-0000-4000-a000-000000000004'] }), 'student must be in the class');
  assert.equal(ok(await grant(teacher, { p_dont_count: true, p_extra_minutes: 5 })), 1);

  assert.equal(ok(await student.from('attempt_grants').select('reason')).length, 1, 'student reads their own grant');
  assert.equal(ok(await other.from('attempt_grants').select('id')).length, 0, 'another learner reads none');
  assert.equal(ok(await outsider.from('attempt_grants').select('id')).length, 0, 'another class’s teacher reads none');
  assert.equal(ok(await teacher.from('attempt_grants').select('id')).length, 1, 'class teacher reads it');
  const note = ok(await student.from('notifications').select('title, body').eq('type', 'attempt_granted'));
  assert.equal(note[0].title, 'Your teacher gave you another attempt at CPU quiz');
  assert.match(note[0].body, /5 min extra time/);

  const t1 = ok(await student.rpc('get_attempt', { p_attempt: first }));
  assert.equal(t1.attempt.not_counted, true); assert.equal(t1.result.not_counted, true); assert.equal(Number(t1.result.percentage), 0, 'score kept for the record');
  assert.equal(ok(await student.from('assessment_results').select('attempt_id').eq('assessment_id', QUIZ)).length, 0, 'not counted: out of scores and best attempt');

  const second = await takeQuiz('80');
  const t2 = ok(await student.rpc('get_attempt', { p_attempt: second }));
  const minutes = (new Date(t2.attempt.deadline_at) - new Date(t2.attempt.started_at)) / 60000;
  assert.ok(minutes > 14.9 && minutes < 15.1, `10 min + 5 extra, got ${minutes}`);
  ok(await student.rpc('submit_attempt', { p_attempt: second }));
  const best = ok(await student.rpc('my_grades')).filter((r) => r.item_id === QUIZ);
  assert.equal(Number(best[0].pct), 100, 'best attempt counts only the second');
  denied(await student.rpc('start_attempt', { p_assessment: QUIZ }), '2 of 2 used');
  const mine = ok(await student.rpc('learner_work')).assessments.find((a) => a.id === QUIZ);
  assert.equal(mine.grant.extra_attempts, 1); assert.equal(mine.attempts.find((t) => t.id === first).not_counted, true);
});

test('teachers close stuck attempts (submit or void); admins can grant; other teachers cannot close', async () => {
  assert.equal(ok(await grant(owner, { p_extra: 2, p_reason: 'Power cut' })), 1, 'admin can grant');
  const stuck = ok(await student.rpc('start_attempt', { p_assessment: QUIZ }));
  denied(await outsider.rpc('close_attempt', { p_attempt: stuck, p_action: 'void' }), 'another teacher cannot close');
  denied(await student.rpc('close_attempt', { p_attempt: stuck, p_action: 'void' }), 'learner cannot close');
  assert.equal(ok(await teacher.rpc('close_attempt', { p_attempt: stuck, p_action: 'void' })), 'void');
  denied(await teacher.rpc('close_attempt', { p_attempt: stuck, p_action: 'submit' }), 'already closed');

  const saved = await takeQuiz('80');
  assert.equal(ok(await teacher.rpc('close_attempt', { p_attempt: saved, p_action: 'submit' })), 'graded', 'submitted with the saved answer');
  denied(await student.rpc('start_attempt', { p_assessment: QUIZ }), '4 of 4 used');

  const rows = ok(await teacher.rpc('assessment_results_overview', { p_assessment: QUIZ }));
  const mineRows = rows.filter((r) => r.user_id === STUDENT);
  assert.equal(mineRows.length, 4); assert.equal(mineRows.filter((r) => r.status === 'void').length, 1);
  assert.equal(mineRows.filter((r) => r.status === 'graded' && !r.not_counted).length, 2, 'two counted, marked attempts');
  assert.equal(mineRows.filter((r) => r.not_counted).length, 1); assert.ok(mineRows.every((r) => r.allowed_attempts === 4));
  const log = ok(await teacher.rpc('assessment_grants', { p_assessment: QUIZ }));
  assert.deepEqual(log.map((g) => g.reason), ['Power cut', 'Network dropped during quiz']);
  assert.equal(log[1].excluded_attempt_no, 1);
  denied(await outsider.rpc('assessment_grants', { p_assessment: QUIZ }), 'log is for the class’s teachers');
});

test('a new deadline lets one student in after the quiz has closed', async () => {
  await db.query(`update public.assessments set closes_at = now() - interval '1 minute' where id = $1`, [QUIZ]);
  denied(await grant(teacher, { p_learners: [OTHER] }), 'a learner from another school is refused');
  denied(await grant(teacher, { p_new_close_at: new Date(Date.now() - 60000).toISOString() }), 'deadline must be in the future');
  ok(await grant(teacher, { p_new_close_at: new Date(Date.now() + 3600000).toISOString(), p_reason: 'Was in hospital' }));
  const id = ok(await student.rpc('start_attempt', { p_assessment: QUIZ }), 'can start after the normal close');
  const t = ok(await student.rpc('get_attempt', { p_attempt: id }));
  assert.ok(new Date(t.attempt.deadline_at) > new Date(), 'deadline in the future');
});
