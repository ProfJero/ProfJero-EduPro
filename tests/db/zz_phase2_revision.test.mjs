// Phase 2.4 · Revision from mistakes (features.revision). Protecting assessments: nothing is collected or served
// while the quiz is open for anyone (close time, extended deadlines, running attempts), or while the question is in
// another open quiz or an unclosed daily challenge. Spacing 1, 2, 4, 8, 16; 10 a day; only the student sees items.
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
const KOFI = '00000000-0000-4000-a000-000000000007'; // student@ (took the quiz)
const AMA = '00000000-0000-4000-a000-000000000003'; // learner@ (classmate)
const TEACHER = '00000000-0000-4000-a000-000000000006';
const id = (k, i) => `00000000-0000-4000-${k}-0000000024${String(i).padStart(2, '0')}`;
const BANK = id('e000', 0);
const Q = [1, 2, 3, 4].map((i) => id('e100', i)); // Q[0] wrong, Q[1] right, Q[2] unanswered, Q[3] essay-free spare
const OPT = (i, ok) => id(ok ? 'e200' : 'e201', i);
const QUIZ = id('e300', 1); const QUIZ_B = id('e300', 2); const EXAM = id('e300', 3);
const T1 = id('e400', 1);

let db, kofi, ama, teacher, admin;
const sw = (on) => db.query(`update public.platform_settings set value = $1::jsonb where key = 'features.revision'`, [JSON.stringify(on)]);
const lim = (v) => db.query(`update public.platform_settings set value = $1::jsonb where key = 'limits.revision'`, [JSON.stringify(v)]);
const tick = async () => (await db.query(`select private.revision_tick() n`)).rows[0].n;
const items = async (u) => (await db.query(`select question_id, interval_days, due_on::text, source from public.revision_items where user_id = $1 order by question_id`, [u])).rows;
const pick = (i, right = true) => ({ option_id: OPT(i, right) });

before(async () => {
  db = new pg.Client({ connectionString: DB_URL }); await db.connect();
  await db.query(`insert into public.school_memberships (school_id, user_id, role) values ($1, $2, 'student') on conflict do nothing`, [SCHOOL, AMA]);
  await db.query(`insert into public.class_enrolments (class_id, user_id, status) values ($1, $2, 'active') on conflict (class_id, user_id) do update set status = 'active'`, [CLASS, AMA]);
  await db.query(`insert into public.question_banks (id, title, owner_id, school_id) values ($1, 'Revision bank', $2, $3) on conflict do nothing`, [BANK, TEACHER, SCHOOL]);
  for (let i = 1; i <= 4; i++) {
    await db.query(`insert into public.questions (id, bank_id, type, prompt, explanation) values ($1, $2, 'multiple_choice', $3, 'Because yes.') on conflict do nothing`, [Q[i - 1], BANK, `Revision question ${i}?`]);
    await db.query(`insert into public.question_options (id, question_id, label, position) values ($1, $3, 'Yes', 0), ($2, $3, 'No', 1) on conflict do nothing`, [OPT(i, true), OPT(i, false), Q[i - 1]]);
    await db.query(`insert into public.question_answer_keys (question_id, answer) values ($1, $2) on conflict do nothing`, [Q[i - 1], { correct: [OPT(i, true)] }]);
  }
  // Quiz A: open for another hour. Kofi has handed in: Q1 wrong, Q2 right, Q3 unanswered.
  await db.query(`insert into public.assessments (id, title, kind, class_id, created_by, status, closes_at, results_visibility, max_attempts)
    values ($1, 'Revision quiz A', 'quiz', $2, $3, 'published', now() + interval '1 hour', 'immediate', 1)`, [QUIZ, CLASS, TEACHER]);
  for (const [i, q] of Q.slice(0, 3).entries()) await db.query(`insert into public.assessment_questions (assessment_id, question_id, position) values ($1, $2, $3)`, [QUIZ, q, i]);
  await db.query(`insert into public.assessment_attempts (id, assessment_id, user_id, attempt_no, status, submitted_at, question_order) values ($1, $2, $3, 1, 'graded', now(), $4)`, [T1, QUIZ, KOFI, Q.slice(0, 3)]);
  await db.query(`insert into public.attempt_answers (attempt_id, question_id, response, is_correct, awarded_marks) values ($1, $2, $3, false, 0), ($1, $4, $5, true, 1)`,
    [T1, Q[0], pick(1, false), Q[1], pick(2)]);
  [kofi, ama, teacher, admin] = await Promise.all(['student@profjero.test', 'learner@profjero.test', 'schoolteacher@profjero.test', 'owner@profjero.test'].map(as));
});
after(async () => { await sw(false); await lim({}); await db.end(); });

test('switched off: nothing collected, nothing served', async () => {
  await sw(false);
  await db.query(`update public.assessments set closes_at = now() - interval '1 minute' where id = $1`, [QUIZ]);
  assert.equal(await tick(), 0);
  denied(await kofi.rpc('revision_today'));
  denied(await kofi.rpc('revision_answer', { p_question: Q[0], p_response: pick(1) }));
  await db.query(`update public.assessments set closes_at = now() + interval '1 hour' where id = $1`, [QUIZ]);
});

test('held while classmates can still take the quiz: not collected, and Revise never gives the answer', async () => {
  await sw(true);
  assert.equal(await tick(), 0, 'the quiz is open for everyone else');
  assert.deepEqual(await items(KOFI), []);
  // Even if an item existed (e.g. from an earlier quiz with the same bank question), it is held back and the answer refused.
  await db.query(`insert into public.revision_items (user_id, question_id, source, source_id, due_on) values ($1, $2, 'assessment', $3, private.accra_today())`, [KOFI, Q[0], QUIZ]);
  const today = ok(await kofi.rpc('revision_today'));
  assert.equal(today.questions.length, 0, 'not served while the quiz is open');
  const r = await kofi.rpc('revision_answer', { p_question: Q[0], p_response: pick(1) });
  denied(r, 'no answer while classmates can take the quiz');
  assert.match(r.error.message, /still open/);
  assert.equal(JSON.stringify(today).includes(OPT(1, true)) && JSON.stringify(today).includes('correct'), false);
  // the Home count does not include it either
  assert.equal(ok(await kofi.rpc('my_daily_challenges')).revision_due, 0);
  await db.query(`delete from public.revision_items where user_id = $1`, [KOFI]);
});

test('held after the close time while an extended deadline or a running attempt remains', async () => {
  await sw(true);
  await db.query(`update public.assessments set closes_at = now() - interval '1 minute' where id = $1`, [QUIZ]);
  // a classmate was given an extra attempt until tomorrow
  await db.query(`insert into public.attempt_grants (assessment_id, learner_id, extra_attempts, new_close_at, reason, granted_by) values ($1, $2, 1, now() + interval '1 day', 'Was ill', $3)`, [QUIZ, AMA, TEACHER]);
  assert.equal(await tick(), 0, 'an extended deadline keeps it held');
  await db.query(`update public.attempt_grants set new_close_at = now() - interval '1 minute' where assessment_id = $1`, [QUIZ]);
  // a classmate still in the middle of an attempt
  await db.query(`insert into public.assessment_attempts (assessment_id, user_id, attempt_no, status, deadline_at, question_order) values ($1, $2, 1, 'in_progress', now() + interval '10 minutes', $3)`, [QUIZ, AMA, Q.slice(0, 3)]);
  assert.equal(await tick(), 0, 'a running attempt keeps it held');
  await db.query(`delete from public.assessment_attempts where assessment_id = $1 and user_id = $2`, [QUIZ, AMA]);
  // closed for everyone: the wrong and the unanswered questions are collected, the right one is not
  assert.equal(await tick(), 1);
  assert.deepEqual((await items(KOFI)).map((i) => i.question_id), [Q[0], Q[2]]);
  assert.equal(await tick(), 0, 'each student is collected once');
});

test('a question reused in another open quiz, or in a daily challenge open right now, is held back', async () => {
  await sw(true);
  await db.query(`insert into public.assessments (id, title, kind, class_id, created_by, status, closes_at) values ($1, 'Revision quiz B', 'quiz', $2, $3, 'published', now() + interval '2 days')`, [QUIZ_B, CLASS, TEACHER]);
  await db.query(`insert into public.assessment_questions (assessment_id, question_id) values ($1, $2)`, [QUIZ_B, Q[0]]);
  let ids = ok(await kofi.rpc('revision_today')).questions.map((q) => q.id);
  assert.deepEqual(ids, [Q[2]], 'Q1 is in quiz B, still open');
  denied(await kofi.rpc('revision_answer', { p_question: Q[0], p_response: pick(1) }));
  await db.query(`delete from public.assessment_questions where assessment_id = $1`, [QUIZ_B]);
  // a challenge booked for tomorrow does not hold them back
  await db.query(`insert into public.daily_challenges (class_id, title, day, opens_at, closes_at, question_ids, created_by)
    values ($1, 'Tomorrow', private.accra_today() + 1, now() + interval '1 day', now() + interval '1 day 2 hours', $2, $3)`, [CLASS, [Q[2], Q[3], Q[1], Q[0], Q[3]], TEACHER]);
  ids = ok(await kofi.rpc('revision_today')).questions.map((q) => q.id);
  assert.deepEqual(ids.sort(), [Q[0], Q[2]].sort(), 'tomorrow’s challenge is not open yet');
  // ...but a challenge that is open right now does
  await db.query(`update public.daily_challenges set opens_at = now() - interval '1 minute', closes_at = now() + interval '1 hour' where title = 'Tomorrow'`);
  ids = ok(await kofi.rpc('revision_today')).questions.map((q) => q.id);
  assert.deepEqual(ids, [], 'both are in a challenge classmates can take now');
  denied(await kofi.rpc('revision_answer', { p_question: Q[2], p_response: pick(3) }));
  await db.query(`delete from public.daily_challenges where title = 'Tomorrow'`);
  ids = ok(await kofi.rpc('revision_today')).questions.map((q) => q.id);
  assert.deepEqual(ids.sort(), [Q[0], Q[2]].sort());
  assert.ok(!JSON.stringify(ok(await kofi.rpc('revision_today'))).includes('"answer"'), 'no answers are sent with the questions');
});

test('spacing: right -> 1, 2, 4, 8, 16 days then learned; wrong -> tomorrow; not due -> refused', async () => {
  await sw(true);
  let r = ok(await kofi.rpc('revision_answer', { p_question: Q[0], p_response: pick(1) }));
  assert.equal(r.correct, true); assert.equal(r.next_in_days, 1); assert.equal(r.explanation, 'Because yes.');
  assert.deepEqual(r.answer, { correct: [OPT(1, true)] }, 'the answer comes back only after answering');
  denied(await kofi.rpc('revision_answer', { p_question: Q[0], p_response: pick(1) }), 'not due again today');
  for (const [from, to] of [[1, 2], [2, 4], [4, 8], [8, 16]]) {
    await db.query(`update public.revision_items set due_on = private.accra_today(), interval_days = $3 where user_id = $1 and question_id = $2`, [KOFI, Q[0], from]);
    r = ok(await kofi.rpc('revision_answer', { p_question: Q[0], p_response: pick(1) }));
    assert.equal(r.next_in_days, to);
  }
  await db.query(`update public.revision_items set due_on = private.accra_today() where user_id = $1 and question_id = $2`, [KOFI, Q[0]]);
  r = ok(await kofi.rpc('revision_answer', { p_question: Q[0], p_response: pick(1) }));
  assert.equal(r.learned, true);
  assert.ok(!(await items(KOFI)).some((i) => i.question_id === Q[0]), 'learned items are removed');
  r = ok(await kofi.rpc('revision_answer', { p_question: Q[2], p_response: pick(3, false) }));
  assert.equal(r.correct, false); assert.equal(r.next_in_days, 1);
  denied(await ama.rpc('revision_answer', { p_question: Q[2], p_response: pick(3) }), 'not on her list');
});

test('exams are left out by default; answers hidden by the teacher are left out; daily challenges after they close', async () => {
  await sw(true);
  await db.query(`insert into public.assessments (id, title, kind, class_id, created_by, status, closes_at, results_visibility) values ($1, 'Revision exam', 'exam', $2, $3, 'published', now() - interval '1 minute', 'immediate')`, [EXAM, CLASS, TEACHER]);
  await db.query(`insert into public.assessment_questions (assessment_id, question_id) values ($1, $2)`, [EXAM, Q[3]]);
  await db.query(`insert into public.assessment_attempts (assessment_id, user_id, attempt_no, status, submitted_at, question_order) values ($1, $2, 1, 'graded', now(), $3)`, [EXAM, AMA, [Q[3]]]);
  assert.equal(await tick(), 0, 'exam: off by default');
  await db.query(`update public.assessments set use_for_revision = true, show_correct_answers = false where id = $1`, [EXAM]);
  assert.equal(await tick(), 0, 'the teacher hides correct answers');
  await db.query(`update public.assessments set show_correct_answers = true where id = $1`, [EXAM]);
  assert.equal(await tick(), 1, 'the teacher turned revision on for this exam');
  assert.deepEqual((await items(AMA)).map((i) => i.question_id), [Q[3]]);
  // a daily challenge: held until it closes, then the wrong answers are collected
  await db.query(`delete from public.daily_challenges where class_id = $1 and day = private.accra_today()`, [CLASS]); // earlier test files may leave one
  const ch = (await db.query(`insert into public.daily_challenges (class_id, title, day, opens_at, closes_at, question_ids, created_by)
    values ($1, 'Today', private.accra_today(), now() - interval '1 hour', now() + interval '1 hour', $2, $3) returning id`,
    [CLASS, [Q[0], Q[1], Q[2], Q[3], Q[1]], TEACHER])).rows[0].id;
  await db.query(`insert into public.daily_challenge_attempts (challenge_id, user_id, total, submitted_at, correct, points, answers) values ($1, $2, 5, now(), 3, 30, $3)`,
    [ch, AMA, { [Q[0]]: pick(1, false), [Q[1]]: pick(2), [Q[2]]: pick(3), [Q[3]]: pick(4) }]);
  assert.equal(await tick(), 0, 'held while classmates can still take today’s challenge');
  await db.query(`update public.daily_challenges set opens_at = now() - interval '2 hours', closes_at = now() - interval '1 minute' where id = $1`, [ch]);
  assert.equal(await tick(), 1);
  assert.ok((await items(AMA)).some((i) => i.question_id === Q[0] && i.source === 'challenge'));
});

test('limits: at most 10 a day (editable) and 300 items per student (editable)', async () => {
  await sw(true);
  await db.query(`delete from public.revision_items where user_id = $1`, [KOFI]);
  await db.query(`delete from public.daily_challenges where class_id = $1`, [CLASS]);
  const extra = (await db.query(`insert into public.questions (bank_id, type, prompt) select $1, 'true_false', 'Extra ' || g from generate_series(1, 12) g returning id`, [BANK])).rows.map((r) => r.id);
  for (const q of extra) await db.query(`select private.revision_add($1, $2, 'assessment', $3)`, [KOFI, q, QUIZ]);
  assert.equal(ok(await kofi.rpc('revision_today')).questions.length, 10);
  assert.equal(ok(await kofi.rpc('my_daily_challenges')).revision_due, 10);
  await lim({ daily: 5, max_items: 12 });
  assert.equal(ok(await kofi.rpc('revision_today')).questions.length, 5);
  await db.query(`select private.revision_add($1, $2, 'assessment', $3)`, [KOFI, Q[3], QUIZ]);
  assert.equal((await items(KOFI)).length, 12, 'no more than the cap');
  await lim({});
});

test('privacy: only the student reads their items; nobody can write them directly', async () => {
  await sw(true);
  const mine = ok(await kofi.from('revision_items').select('user_id'));
  assert.ok(mine.length > 0 && mine.every((r) => r.user_id === KOFI));
  assert.equal(ok(await ama.from('revision_items').select('user_id').eq('user_id', KOFI)).length, 0, 'not a classmate');
  assert.equal(ok(await teacher.from('revision_items').select('user_id').eq('user_id', KOFI)).length, 0, 'not the teacher');
  assert.equal(ok(await admin.from('revision_items').select('user_id').eq('user_id', KOFI)).length, 0, 'not an admin');
  denied(await kofi.from('revision_items').insert({ user_id: KOFI, question_id: Q[1], source: 'assessment', source_id: QUIZ, due_on: '2026-01-01' }));
  denied(await kofi.from('revision_items').update({ interval_days: 16 }).eq('user_id', KOFI));
  denied(await kofi.schema('private').from('revision_collected').select('*'));
  await assert.rejects(db.query(`update public.platform_settings set value = '{"daily": "lots"}' where key = 'limits.revision'`));
});
