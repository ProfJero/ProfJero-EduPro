// Phase 2.7 · Live class activities (features.live_activities). Students never see each other's answers, only
// their own and class totals after the teacher reveals; answers go to the server, which tells a teacher-only
// channel. The paced quiz only uses questions not in an open (or future) assessment. Text answers reach the
// projector only when the teacher shows one, without a name.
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
const KOFI = '00000000-0000-4000-a000-000000000007'; // student@
const KWAME = '00000000-0000-4000-a000-000000000003'; // learner@
const OUTSIDER = '00000000-0000-4000-a000-000000000009'; // otherstudent@: not in the class
const TEACHER = '00000000-0000-4000-a000-000000000006'; // schoolteacher@: the class teacher
const id = (k, i) => `00000000-0000-4000-${k}-0000000029${String(i).padStart(2, '0')}`;
const BANK = id('e000', 0);
const Q = [1, 2, 3].map((i) => id('e100', i)); // Q1 free in the bank, Q2 in an open quiz, Q3 in a closed quiz
const OPT = (q, o) => id(`e2${o}0`, q);
const OPEN_QUIZ = id('e300', 1);
const CLOSED_QUIZ = id('e300', 2);

let db, kofi, kwame, outsider, teacher, otherTeacher, admin;
const sw = (on) => db.query(`update public.platform_settings set value = $1::jsonb where key = 'features.live_activities'`, [JSON.stringify(on)]);
async function topicAllowed(user, topic) {
  await db.query('begin');
  try {
    await db.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: user, role: 'authenticated' })]);
    await db.query('set local role authenticated');
    return (await db.query('select private.live_topic_allowed($1) ok', [topic])).rows[0].ok;
  } finally { await db.query('rollback'); }
}
const sent = async (topic) => (await db.query(`select event, payload from realtime.messages where topic = $1 order by inserted_at`, [topic])).rows;

before(async () => {
  db = new pg.Client({ connectionString: DB_URL }); await db.connect();
  await db.query(`insert into public.school_memberships (school_id, user_id, role) values ($1, $2, 'student') on conflict do nothing`, [SCHOOL, KWAME]);
  await db.query(`insert into public.class_enrolments (class_id, user_id, status) values ($1, $2, 'active') on conflict (class_id, user_id) do update set status = 'active'`, [CLASS, KWAME]);
  await db.query(`insert into public.question_banks (id, title, owner_id, school_id) values ($1, 'Live bank', $2, $3) on conflict do nothing`, [BANK, TEACHER, SCHOOL]);
  for (let i = 1; i <= 3; i++) {
    await db.query(`insert into public.questions (id, bank_id, type, prompt) values ($1, $2, 'multiple_choice', $3) on conflict do nothing`, [Q[i - 1], BANK, `Live question ${i}?`]);
    await db.query(`insert into public.question_options (id, question_id, label, position) values ($1, $3, 'A', 0), ($2, $3, 'B', 1) on conflict do nothing`, [OPT(i, 0), OPT(i, 1), Q[i - 1]]);
    await db.query(`insert into public.question_answer_keys (question_id, answer) values ($1, $2) on conflict do nothing`, [Q[i - 1], { correct: [OPT(i, 0)] }]);
  }
  await db.query(`insert into public.assessments (id, title, kind, class_id, created_by, status, closes_at) values
    ($1, 'Open quiz', 'quiz', $3, $4, 'published', now() + interval '2 days'),
    ($2, 'Closed quiz', 'quiz', $3, $4, 'published', now() - interval '1 day')`, [OPEN_QUIZ, CLOSED_QUIZ, CLASS, TEACHER]);
  await db.query(`insert into public.assessment_questions (assessment_id, question_id, position) values ($1, $2, 0), ($3, $4, 0)`, [OPEN_QUIZ, Q[1], CLOSED_QUIZ, Q[2]]);
  [kofi, kwame, outsider, teacher, otherTeacher, admin] = await Promise.all(['student@profjero.test', 'learner@profjero.test', 'otherstudent@profjero.test',
    'schoolteacher@profjero.test', 'teacher@profjero.test', 'owner@profjero.test'].map(as));
});

after(async () => {
  await sw(false);
  await db.query(`delete from public.live_activities where class_id = $1`, [CLASS]);
  await db.query(`delete from public.assessments where id = any ($1)`, [[OPEN_QUIZ, CLOSED_QUIZ]]);
  await db.query(`delete from public.question_banks where id = $1`, [BANK]);
  await db.end();
});

test('switched off: nobody can start or join', async () => {
  await sw(false);
  denied(await teacher.rpc('live_start', { p_class: CLASS, p_kind: 'quick', p_title: '', p_items: [{ type: 'true_false', prompt: 'Off?' }] }));
  assert.equal(ok(await kofi.rpc('live_running_in_class', { p_class: CLASS })), null);
});

test('quick question: students see only their own answer until reveal, then class totals; the teacher channel gets the answers', async () => {
  await sw(true);
  const aid = ok(await teacher.rpc('live_start', { p_class: CLASS, p_kind: 'quick', p_title: '', p_items: [{ type: 'choice', prompt: 'Capital of Ghana?', options: ['Kumasi', 'Accra', 'Tamale'], correct: 1 }] }));
  const note = await db.query(`select link from public.notifications where user_id = $1 and type = 'live_activity' order by created_at desc limit 1`, [KOFI]);
  assert.equal(note.rows[0].link, `/learn/activity/${aid}`, 'students are told');
  assert.equal(ok(await kofi.rpc('live_running_in_class', { p_class: CLASS })).id, aid, 'the class page can show a Join banner');
  assert.equal(ok(await outsider.rpc('live_running_in_class', { p_class: CLASS })), null);

  let s = ok(await kofi.rpc('live_state', { p_id: aid }));
  assert.equal(s.items[0].prompt, 'Capital of Ghana?');
  assert.ok(!('correct' in s.items[0]) && !('correct_choice' in s.items[0]), 'no correct answer before reveal');
  ok(await kofi.rpc('live_answer', { p_id: aid, p_index: 0, p_answer: { choice: '1' } }));
  ok(await kwame.rpc('live_answer', { p_id: aid, p_index: 0, p_answer: { choice: '0' } }));
  denied(await outsider.rpc('live_answer', { p_id: aid, p_index: 0, p_answer: { choice: '1' } }), 'not in the class');
  denied(await teacher.rpc('live_answer', { p_id: aid, p_index: 0, p_answer: { choice: '1' } }), 'teachers do not answer');

  s = ok(await kofi.rpc('live_state', { p_id: aid }));
  assert.equal(s.mine['0'].choice, '1');
  assert.equal(s.mine['0'].correct, null, 'right/wrong waits for the reveal');
  assert.ok(!s.items[0].totals, 'no totals before reveal');
  const rows = ok(await kofi.from('live_responses').select('user_id').eq('activity_id', aid));
  assert.deepEqual(rows.map((r) => r.user_id), [KOFI], 'a student reads only their own answer');
  assert.equal(ok(await kofi.from('live_activities').select('id').eq('id', aid)).length, 0, 'students cannot read the activity (it holds the answer)');
  denied(await kofi.rpc('live_answers', { p_id: aid, p_index: 0 }), 'names are for the teacher');

  const t = ok(await teacher.rpc('live_state', { p_id: aid }));
  assert.deepEqual(t.items[0].totals.counts, { 0: 1, 1: 1 });
  const names = ok(await teacher.rpc('live_answers', { p_id: aid, p_index: 0 }));
  assert.equal(names.length, 2);
  assert.equal(ok(await admin.rpc('live_answers', { p_id: aid, p_index: 0 })).length, 2, 'admins can see');
  denied(await otherTeacher.rpc('live_answers', { p_id: aid, p_index: 0 }), 'another class’s teacher cannot');
  denied(await otherTeacher.rpc('live_control', { p_id: aid, p_action: 'reveal' }));

  const toTeacher = await sent(`live:${aid}:t`);
  assert.equal(toTeacher.filter((m) => m.event === 'answer').length, 2, 'each answer tells the teacher channel');
  assert.ok(toTeacher.every((m) => !JSON.stringify(m.payload).includes(KOFI)), 'as totals, without who');
  assert.equal((await sent(`live:${aid}`)).length, 0, 'students hear nothing about answers');

  ok(await teacher.rpc('live_control', { p_id: aid, p_action: 'reveal' }));
  s = ok(await kofi.rpc('live_state', { p_id: aid }));
  assert.equal(s.items[0].correct_choice, '1');
  assert.deepEqual(s.items[0].totals.counts, { 0: 1, 1: 1 });
  assert.equal(s.mine['0'].correct, true);
  denied(await kwame.rpc('live_answer', { p_id: aid, p_index: 0, p_answer: { choice: '1' } }), 'no changing after the reveal');
  const toClass = await sent(`live:${aid}`);
  assert.equal(toClass.length, 1);
  const state = { ...toClass[0].payload }; delete state.id; // realtime.send adds a message id
  assert.deepEqual(state, { index: 0, revealed: true, ended: false }, 'students only get the state');
  ok(await teacher.rpc('live_control', { p_id: aid, p_action: 'end' }));
  assert.equal(ok(await kofi.rpc('live_running_in_class', { p_class: CLASS })), null);
});

test('realtime channels: the class channel is for class members, the teacher channel for the teacher and admins only', async () => {
  const aid = ok(await teacher.rpc('live_start', { p_class: CLASS, p_kind: 'exit', p_title: '' }));
  assert.equal(await topicAllowed(KOFI, `live:${aid}`), true);
  assert.equal(await topicAllowed(KOFI, `live:${aid}:t`), false, 'no student hears the teacher channel');
  assert.equal(await topicAllowed(OUTSIDER, `live:${aid}`), false);
  assert.equal(await topicAllowed(TEACHER, `live:${aid}:t`), true);
  assert.equal(await topicAllowed('00000000-0000-4000-a000-000000000001', `live:${aid}:t`), true, 'platform admin');
  assert.equal(await topicAllowed('00000000-0000-4000-a000-000000000002', `live:${aid}:t`), false, 'another teacher');
  assert.equal(await topicAllowed(KOFI, `live:${aid}:t:x`), false);
});

test('exit ticket: comments reach the projector only when the teacher shows one, without the name', async () => {
  const aid = ok(await teacher.rpc('live_start', { p_class: CLASS, p_kind: 'exit', p_title: '', p_items: [{ type: 'short', prompt: 'One thing you learned?' }] }));
  const s = ok(await kofi.rpc('live_state', { p_id: aid }));
  assert.deepEqual(s.items.map((i) => i.type), ['scale', 'short', 'text']);
  ok(await kofi.rpc('live_answer', { p_id: aid, p_index: 0, p_answer: { choice: '1' } }));
  ok(await kofi.rpc('live_answer', { p_id: aid, p_index: 2, p_answer: { text: 'Please go over photosynthesis again' } }));
  ok(await kwame.rpc('live_answer', { p_id: aid, p_index: 0, p_answer: { choice: '4' - 1 + '' } }));
  const t = ok(await teacher.rpc('live_state', { p_id: aid }));
  assert.equal(t.shown, null, 'nothing shown by itself');
  assert.equal(t.items[2].totals.total, 1);
  assert.ok(!JSON.stringify(t.items).includes('photosynthesis'), 'the state carries no written answers');
  const answers = ok(await teacher.rpc('live_answers', { p_id: aid, p_index: 0 }));
  assert.equal(answers.find((a) => a.user_id === KOFI).choice, '1', 'the teacher can see who chose 1–2');
  denied(await kofi.rpc('live_control', { p_id: aid, p_action: 'show', p_arg: { user_id: KOFI, item_index: 2 } }));
  const shown = ok(await teacher.rpc('live_control', { p_id: aid, p_action: 'show', p_arg: { user_id: KOFI, item_index: 2 } }));
  assert.equal(shown.shown, 'Please go over photosynthesis again');
  const msg = (await sent(`live:${aid}:t`)).at(-1);
  assert.equal(msg.payload.shown, 'Please go over photosynthesis again');
  assert.ok(!JSON.stringify(msg.payload).includes(KOFI), 'shown without the student');
  assert.equal((await sent(`live:${aid}`)).length, 0, 'the class channel never carries it');
  const other = ok(await kwame.rpc('live_state', { p_id: aid }));
  assert.ok(!JSON.stringify(other).includes('photosynthesis'), 'classmates never get it');
  ok(await teacher.rpc('live_control', { p_id: aid, p_action: 'end' }));
});

test('paced quiz: only questions not in an open or future assessment; practice only', async () => {
  const list = ok(await teacher.rpc('live_quiz_questions', { p_class: CLASS, p_bank: BANK }));
  assert.deepEqual(Object.fromEntries(list.map((q) => [q.id, q.in_use])), { [Q[0]]: false, [Q[1]]: true, [Q[2]]: false });
  denied(await kofi.rpc('live_quiz_questions', { p_class: CLASS, p_bank: BANK }));
  const r = await teacher.rpc('live_start', { p_class: CLASS, p_kind: 'quiz', p_title: 'Warm-up', p_question_ids: [Q[0], Q[1]] });
  denied(r, 'a question in a quiz classmates can still take is refused');
  assert.match(r.error.message, /still open/);
  await db.query(`update public.assessments set closes_at = now() + interval '5 days', status = 'draft' where id = $1`, [CLOSED_QUIZ]);
  denied(await teacher.rpc('live_start', { p_class: CLASS, p_kind: 'quiz', p_title: 'Warm-up', p_question_ids: [Q[2]] }), 'a future quiz’s questions are refused too');
  await db.query(`update public.assessments set closes_at = now() - interval '1 day', status = 'published' where id = $1`, [CLOSED_QUIZ]);
  const fromClosed = ok(await teacher.rpc('live_quiz_questions', { p_class: CLASS, p_assessment: CLOSED_QUIZ }));
  assert.deepEqual(fromClosed.map((q) => q.in_use), [false]);

  const aid = ok(await teacher.rpc('live_start', { p_class: CLASS, p_kind: 'quiz', p_title: 'Warm-up', p_question_ids: [Q[0], Q[2]] }));
  let s = ok(await kofi.rpc('live_state', { p_id: aid }));
  assert.equal(s.items.length, 1, 'one question at a time');
  assert.ok(!JSON.stringify(s).includes('question_id') && !JSON.stringify(s).includes('correct_choice'));
  ok(await kofi.rpc('live_answer', { p_id: aid, p_index: 0, p_answer: { choice: OPT(1, 0) } }));
  denied(await kofi.rpc('live_answer', { p_id: aid, p_index: 1, p_answer: { choice: OPT(3, 0) } }), 'not the current question');
  denied(await kofi.rpc('live_answer', { p_id: aid, p_index: 0, p_answer: { choice: 'nope' } }));
  ok(await teacher.rpc('live_control', { p_id: aid, p_action: 'reveal' }));
  s = ok(await kofi.rpc('live_state', { p_id: aid }));
  assert.equal(s.items[0].correct_choice, OPT(1, 0));
  assert.equal(s.mine['0'].correct, true);
  ok(await teacher.rpc('live_control', { p_id: aid, p_action: 'next' }));
  s = ok(await kofi.rpc('live_state', { p_id: aid }));
  assert.equal(s.index, 1);
  assert.ok(!s.items[0].correct_choice, 'the next question starts hidden');
  denied(await teacher.rpc('live_control', { p_id: aid, p_action: 'next' }), 'that was the last');
  const marks = await db.query(`select count(*)::int n from public.assessment_attempts where user_id = $1 and assessment_id = any ($2)`, [KOFI, [OPEN_QUIZ, CLOSED_QUIZ]]);
  assert.equal(marks.rows[0].n, 0, 'nothing in the gradebook');
  ok(await teacher.rpc('live_control', { p_id: aid, p_action: 'end' }));
});

test('ends by itself at the time limit; nightly cleanup drops quick answers unless kept', async () => {
  const quick = ok(await teacher.rpc('live_start', { p_class: CLASS, p_kind: 'quick', p_title: '', p_items: [{ type: 'short', prompt: 'Any questions?' }] }));
  ok(await kofi.rpc('live_answer', { p_id: quick, p_index: 0, p_answer: { text: 'No' } }));
  await db.query(`update public.live_activities set ends_at = now() - interval '1 second' where id = $1`, [quick]);
  denied(await kwame.rpc('live_answer', { p_id: quick, p_index: 0, p_answer: { text: 'Late' } }), 'ended by the time limit');
  assert.equal(ok(await kofi.rpc('live_running_in_class', { p_class: CLASS })), null);
  const kept = ok(await teacher.rpc('live_start', { p_class: CLASS, p_kind: 'quick', p_title: '', p_items: [{ type: 'short', prompt: 'Keep me' }] }));
  ok(await kofi.rpc('live_answer', { p_id: kept, p_index: 0, p_answer: { text: 'Yes' } }));
  ok(await teacher.rpc('live_control', { p_id: kept, p_action: 'end' }));
  ok(await teacher.rpc('live_control', { p_id: kept, p_action: 'keep', p_arg: { keep: true } }));
  await db.query(`update public.live_activities set ends_at = now() - interval '2 days', ended_at = case when ended_at is null then null else now() - interval '2 days' end where class_id = $1`, [CLASS]);
  const others = `select count(*)::int n from public.live_responses r join public.live_activities a on a.id = r.activity_id where a.class_id = $1 and a.kind <> 'quick'`;
  const before = (await db.query(others, [CLASS])).rows[0].n;
  await db.query(`select private.cleanup_live()`);
  const left = await db.query(`select a.id, a.kind, a.ended_at is not null ended, (select count(*)::int from public.live_responses r where r.activity_id = a.id) n
    from public.live_activities a where a.class_id = $1`, [CLASS]);
  const by = Object.fromEntries(left.rows.map((r) => [r.id, r]));
  assert.equal(by[quick].n, 0, 'unkept quick answers removed');
  assert.equal(by[quick].ended, true, 'overdue activity marked ended');
  assert.equal(by[kept].n, 1, 'kept results stay');
  assert.ok(before > 0);
  assert.equal((await db.query(others, [CLASS])).rows[0].n, before, 'quizzes and exit tickets keep their answers');
});
