// 1.8b One question at a time: only the current question is accepted, no going back, later questions
// stay hidden, the mode is fixed when the attempt starts, right/wrong only as far as the teacher allows,
// offline waiting added back to the timer (10 min cap), time-up submits the typed draft, the admin's
// allowed modes, another learner refused, and with the switch off everything is "all at once".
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
const QUIZ = '00000000-0000-4000-e1b0-000000000001'; const BANK = '00000000-0000-4000-e1b0-000000000002';
const Q = [1, 2, 3, 4].map((n) => `00000000-0000-4000-e1b0-00000000001${n}`);
const RIGHT = Q.map((_, i) => `00000000-0000-4000-e1b0-00000000002${i + 1}`);
const WRONG = Q.map((_, i) => `00000000-0000-4000-e1b0-00000000003${i + 1}`);
let db, owner, student, other, teacher;
const DEFAULTS = { block_copy: false, watermark: false, fullscreen: false, hide_on_leave: false, leave_limit: 3, on_limit: 'warn' };

before(async () => {
  db = new pg.Client({ connectionString: DB_URL }); await db.connect();
  await db.query(`insert into public.question_banks (id, title, owner_id) values ($1, 'One at a time bank', $2)`, [BANK, CLASS_TEACHER]);
  for (const [i, id] of Q.entries()) {
    await db.query(`insert into public.questions (id, bank_id, type, prompt, marks, explanation) values ($1, $2, 'multiple_choice', $3, 1, $4)`, [id, BANK, `Question ${i + 1}`, `Because ${i + 1}`]);
    await db.query(`insert into public.question_options (id, question_id, label, position) values ($1, $2, 'Right', 0), ($3, $2, 'Wrong', 1)`, [RIGHT[i], id, WRONG[i]]);
    await db.query(`insert into public.question_answer_keys (question_id, answer) values ($1, $2)`, [id, { correct: [RIGHT[i]] }]);
  }
  await db.query(`insert into public.assessments (id, title, class_id, status, max_attempts, duration_minutes, closes_at, results_visibility, created_by)
                  values ($1, 'One at a time quiz', $2, 'published', 50, 30, now() + interval '1 day', 'manual', $3)`, [QUIZ, CLASS, CLASS_TEACHER]);
  for (const [i, id] of Q.entries()) await db.query(`insert into public.assessment_questions (assessment_id, question_id, position) values ($1, $2, $3)`, [QUIZ, id, i]);
  [owner, student, other, teacher] = await Promise.all(['owner@profjero.test', 'student@profjero.test', 'otherstudent@profjero.test', 'schoolteacher@profjero.test'].map(as));
});
after(async () => {
  await db.query(`update public.platform_settings set value = 'false' where key = 'features.quiz_integrity'`);
  await db.query(`update public.platform_settings set value = $1 where key = 'integrity.defaults'`, [DEFAULTS]);
  await db.end();
});

const setSwitch = async (on) => ok(await owner.from('platform_settings').update({ value: on }).eq('key', 'features.quiz_integrity'));
const setIntegrity = async (v) => ok(await teacher.from('assessments').update({ integrity: v }).eq('id', QUIZ));
async function fresh() {
  await db.query(`update public.assessment_attempts set status = 'submitted', submitted_at = now() - interval '1 hour' where assessment_id = $1 and status = 'in_progress'`, [QUIZ]);
  return ok(await student.rpc('start_attempt', { p_assessment: QUIZ }), 'start');
}
const get = async (c, id) => ok(await c.rpc('get_attempt', { p_attempt: id }));
const answer = (c, id, q, response, extra = {}) => c.rpc('answer_current', { p_attempt: id, p_question: q, p_response: response, ...extra });
const pick = (qid) => ({ option_id: RIGHT[Q.indexOf(qid)] });

test('switched off: every attempt is all at once and answer_current is refused', async () => {
  await setIntegrity({ delivery: 'one_at_a_time', instant_feedback: true });
  const id = await fresh();
  const p = await get(student, id);
  assert.equal(p.questions.length, 4);
  assert.equal(p.delivery, undefined);
  denied(await answer(student, id, p.questions[0].id, pick(p.questions[0].id)), 'not in this mode');
});

test('only the current question is shown and accepted; later questions stay hidden; no going back', async () => {
  await setSwitch(true);
  await setIntegrity({ delivery: 'one_at_a_time' });
  const id = await fresh();
  const p = await get(student, id);
  assert.deepEqual(p.delivery, { mode: 'one_at_a_time', feedback: false, current: 0, total: 4, credit_seconds: 0 });
  assert.equal(p.questions.length, 1, 'only the current question');
  const { rows: [t] } = await db.query(`select question_order from public.assessment_attempts where id = $1`, [id]);
  const order = t.question_order;
  assert.equal(p.questions[0].id, order[0]);

  // Later questions: refused by answer_current and save_answer, ignored in batched drafts.
  denied(await answer(student, id, order[1], pick(order[1])), 'cannot skip ahead');
  denied(await student.rpc('save_answer', { p_attempt: id, p_question: order[2], p_response: pick(order[2]) }), 'no draft for a later question');
  ok(await student.rpc('save_progress', { p_attempt: id, p_answers: { [order[0]]: { option_id: WRONG[Q.indexOf(order[0])] }, [order[3]]: pick(order[3]) }, p_events: [] }));
  const { rows: drafts } = await db.query(`select question_id from public.attempt_answers where attempt_id = $1`, [id]);
  assert.deepEqual(drafts.map((d) => d.question_id), [order[0]], 'only the current question’s draft is kept');

  // Answer the current one: marked, locked, and the next question comes back in the same reply.
  const r = ok(await answer(student, id, order[0], pick(order[0])));
  assert.equal(r.closed, false); assert.equal(r.current, 1); assert.equal(r.total, 4);
  assert.equal(r.question.id, order[1]); assert.equal(r.feedback, null, 'no feedback unless the teacher allows it');
  assert.equal(r.question.answer_key, undefined);
  const { rows: [a] } = await db.query(`select awarded_marks, is_correct, response from public.attempt_answers where attempt_id = $1 and question_id = $2`, [id, order[0]]);
  assert.equal(Number(a.awarded_marks), 1); assert.equal(a.is_correct, true);

  // A resend of the same answer (reply lost) returns the same next question and changes nothing.
  const again = ok(await answer(student, id, order[0], { option_id: WRONG[Q.indexOf(order[0])] }));
  assert.equal(again.current, 1); assert.equal(again.question.id, order[1]);
  const { rows: [a2] } = await db.query(`select response from public.attempt_answers where attempt_id = $1 and question_id = $2`, [id, order[0]]);
  assert.deepEqual(a2.response, a.response, 'the locked answer is not changed by a resend');

  ok(await answer(student, id, order[1], pick(order[1])));
  denied(await answer(student, id, order[0], pick(order[0])), 'no going back two questions');
  denied(await student.rpc('save_answer', { p_attempt: id, p_question: order[0], p_response: {} }), 'answered questions are locked');

  const p2 = await get(student, id);
  assert.equal(p2.questions.length, 3, 'two answered and the current one');
  assert.deepEqual(p2.questions.map((q) => q.id), order.slice(0, 3));
  assert.equal(p2.questions[0].locked, true); assert.equal(p2.questions[2].locked, undefined);
  assert.equal(p2.questions[0].is_correct, undefined, 'no right/wrong without instant feedback');

  // The teacher sees everything.
  const tp = await get(teacher, id);
  assert.equal(tp.questions.length, 4);

  // After the last question: nothing left to show; hand in as usual.
  ok(await answer(student, id, order[2], pick(order[2])));
  const last = ok(await answer(student, id, order[3], { option_id: WRONG[Q.indexOf(order[3])] }));
  assert.equal(last.current, 4); assert.equal(last.question, null);
  const done = ok(await student.rpc('submit_attempt', { p_attempt: id }));
  assert.notEqual(done.attempt.status, 'in_progress');
  const { rows: [res] } = await db.query(`select score from public.assessment_results where attempt_id = $1`, [id]);
  assert.equal(Number(res.score), 3);
});

test('right/wrong after each question, with the answer only when the teacher shows correct answers', async () => {
  await setIntegrity({ delivery: 'one_at_a_time', instant_feedback: true });
  await db.query(`update public.assessments set show_correct_answers = false where id = $1`, [QUIZ]);
  let id = await fresh();
  let p = await get(student, id);
  assert.equal(p.delivery.feedback, true);
  let q = p.questions[0].id;
  let r = ok(await answer(student, id, q, { option_id: WRONG[Q.indexOf(q)] }));
  assert.equal(r.feedback.is_correct, false);
  assert.equal(r.feedback.explanation, `Because ${Q.indexOf(q) + 1}`);
  assert.equal(r.feedback.answer_key, undefined, 'no answer without show correct answers');
  p = await get(student, id);
  assert.equal(p.questions[0].is_correct, false, 'shown again after a reload');
  assert.equal(p.questions[0].answer_key, undefined);
  assert.equal(p.questions[1].is_correct, undefined, 'nothing for the current question');

  await db.query(`update public.assessments set show_correct_answers = true where id = $1`, [QUIZ]);
  id = await fresh();
  p = await get(student, id);
  q = p.questions[0].id;
  r = ok(await answer(student, id, q, pick(q)));
  assert.equal(r.feedback.is_correct, true);
  assert.deepEqual(r.feedback.answer_key, { correct: [RIGHT[Q.indexOf(q)]] });
  await db.query(`update public.assessments set show_correct_answers = false where id = $1`, [QUIZ]);
});

test('the mode is fixed when the attempt starts', async () => {
  await setIntegrity({ delivery: 'one_at_a_time' });
  const id = await fresh();
  await setIntegrity({ delivery: 'all_at_once' });
  let p = await get(student, id);
  assert.equal(p.delivery.mode, 'one_at_a_time'); assert.equal(p.questions.length, 1);
  const id2 = await fresh();
  await setIntegrity({ delivery: 'one_at_a_time' });
  p = await get(student, id2);
  assert.equal(p.delivery, undefined); assert.equal(p.questions.length, 4);
  denied(await answer(student, id2, p.questions[0].id, pick(p.questions[0].id)), 'an all-at-once attempt stays all at once');
});

test('another learner cannot read or answer the attempt', async () => {
  await setIntegrity({ delivery: 'one_at_a_time' });
  const id = await fresh();
  const p = await get(student, id);
  denied(await other.rpc('get_attempt', { p_attempt: id }));
  denied(await answer(other, id, p.questions[0].id, pick(p.questions[0].id)));
  denied(await other.rpc('save_answer', { p_attempt: id, p_question: p.questions[0].id, p_response: {} }));
  const { rows } = await db.query(`select count(*)::int n from public.attempt_answers where attempt_id = $1`, [id]);
  assert.equal(rows[0].n, 0);
});

test('waiting offline for the next question goes back on the timer, at most 10 minutes, shown as a network issue', async () => {
  await setIntegrity({ delivery: 'one_at_a_time' });
  const id = await fresh();
  const { rows: [t0] } = await db.query(`update public.assessment_attempts set started_at = now() - interval '20 minutes' where id = $1 returning deadline_at, question_order`, [id]);
  const order = t0.question_order;
  const r = ok(await answer(student, id, order[0], pick(order[0]), { p_offline_seconds: 240 }));
  assert.equal(r.added_seconds, 240); assert.equal(r.credit_seconds, 240);
  assert.equal(new Date(r.deadline_at).getTime() - new Date(t0.deadline_at).getTime(), 240_000);
  // Never more than the time since the last answer.
  const r2 = ok(await answer(student, id, order[1], pick(order[1]), { p_offline_seconds: 500 }));
  assert.ok(r2.added_seconds <= 5, `just answered, so almost nothing is added (${r2.added_seconds})`);
  await db.query(`update public.assessment_attempts set last_answer_at = now() - interval '20 minutes' where id = $1`, [id]);
  const r3 = ok(await answer(student, id, order[2], pick(order[2]), { p_offline_seconds: 900 }));
  assert.equal(r3.credit_seconds, 600, 'capped at 10 minutes per attempt');
  const { rows: evs } = await db.query(`select type, counts, detail, seconds from public.attempt_events where attempt_id = $1 and type = 'offline' order by id`, [id]);
  assert.ok(evs.length >= 2);
  assert.ok(evs.every((e) => e.counts === false), 'never counts against the student');
  assert.match(evs[0].detail, /Waiting for the next question · 4 min 0 s added to the timer/);
  const tp = await get(teacher, id);
  assert.ok(tp.events.some((e) => e.type === 'offline' && /added to the timer/.test(e.detail)), 'on the teacher’s timeline');
});

test('when time runs out, the typed draft of the current question is submitted', async () => {
  await setIntegrity({ delivery: 'one_at_a_time' });
  const id = await fresh();
  const p = await get(student, id);
  const q = p.questions[0].id;
  ok(await student.rpc('save_progress', { p_attempt: id, p_answers: { [q]: pick(q) }, p_events: [] }));
  await db.query(`update public.assessment_attempts set deadline_at = now() - interval '2 minutes' where id = $1`, [id]);
  const r = ok(await answer(student, id, q, { option_id: WRONG[Q.indexOf(q)] }));
  assert.equal(r.closed, true);
  const { rows: [t] } = await db.query(`select status, auto_submitted from public.assessment_attempts where id = $1`, [id]);
  assert.ok(['submitted', 'graded'].includes(t.status)); assert.equal(t.auto_submitted, true);
  const { rows: [a] } = await db.query(`select response, is_correct from public.attempt_answers where attempt_id = $1 and question_id = $2`, [id, q]);
  assert.deepEqual(a.response, pick(q), 'the draft typed before time ran out, not the late answer');
  assert.equal(a.is_correct, true);
});

test('the admin chooses the allowed modes and the default; teachers cannot widen them', async () => {
  denied(await owner.from('platform_settings').update({ value: { ...DEFAULTS, allowed_delivery: [] } }).eq('key', 'integrity.defaults'), 'at least one mode');
  denied(await owner.from('platform_settings').update({ value: { ...DEFAULTS, allowed_delivery: ['all_at_once'], delivery: 'one_at_a_time' } }).eq('key', 'integrity.defaults'), 'default must be allowed');
  denied(await teacher.from('assessments').update({ integrity: { delivery: 'one_by_one' } }).eq('id', QUIZ), 'bad mode');
  ok(await owner.from('platform_settings').update({ value: { ...DEFAULTS, allowed_delivery: ['all_at_once'], delivery: 'all_at_once' } }).eq('key', 'integrity.defaults'));
  await setIntegrity({ delivery: 'one_at_a_time', allowed_delivery: ['one_at_a_time'] });
  const { rows: [a] } = await db.query(`select integrity from public.assessments where id = $1`, [QUIZ]);
  assert.equal(a.integrity.allowed_delivery, undefined, 'a teacher’s copy of the allowed list is dropped');
  const id = await fresh();
  const p = await get(student, id);
  assert.equal(p.delivery, undefined, 'a mode the admin no longer allows falls back to the default');
  ok(await owner.from('platform_settings').update({ value: { ...DEFAULTS, allowed_delivery: ['all_at_once', 'one_at_a_time'], delivery: 'one_at_a_time' } }).eq('key', 'integrity.defaults'));
  await setIntegrity({});
  const id2 = await fresh();
  assert.equal((await get(student, id2)).delivery.mode, 'one_at_a_time', 'the admin default applies to untouched assessments');
});
