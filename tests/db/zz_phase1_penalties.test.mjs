// 1.8d Flag details and teacher-applied penalties: settings fixed when an attempt starts, question
// numbers on events, who can apply/undo/read penalties (learner, another learner, class teacher,
// another teacher, admin), the rules (reason, counted flags only, score never below zero), the
// audit log, notifications, "not counted" and "remove one attempt", and the switch being off.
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
const STUDENT = '00000000-0000-4000-a000-000000000007';
const QUIZ = '00000000-0000-4000-e18d-000000000001'; const BANK = '00000000-0000-4000-e18d-000000000002';
const Q = [1, 2, 3, 4].map((n) => `00000000-0000-4000-e18d-00000000001${n}`);
let db, owner, student, other, teacher, outsider;

before(async () => {
  db = new pg.Client({ connectionString: DB_URL }); await db.connect();
  await db.query(`insert into public.question_banks (id, title, owner_id) values ($1, 'Penalty bank', $2)`, [BANK, CLASS_TEACHER]);
  for (const [i, id] of Q.entries()) {
    await db.query(`insert into public.questions (id, bank_id, type, prompt, marks) values ($1, $2, 'short_answer', $3, 2)`, [id, BANK, `Question ${i + 1}`]);
    await db.query(`insert into public.question_answer_keys (question_id, answer) values ($1, '{"accepted": ["yes"]}')`, [id]);
  }
  await db.query(`insert into public.assessments (id, title, class_id, status, max_attempts, duration_minutes, closes_at, results_visibility, created_by)
                  values ($1, 'Penalty quiz', $2, 'published', 5, 30, now() + interval '1 day', 'immediate', $3)`, [QUIZ, CLASS, CLASS_TEACHER]);
  for (const [i, id] of Q.entries()) await db.query(`insert into public.assessment_questions (assessment_id, question_id, position) values ($1, $2, $3)`, [QUIZ, id, i]);
  [owner, student, other, teacher, outsider] = await Promise.all(['owner@profjero.test', 'student@profjero.test', 'otherstudent@profjero.test', 'schoolteacher@profjero.test', 'teacher@profjero.test'].map(as));
});
after(async () => {
  await db.query(`update public.platform_settings set value = 'false' where key = 'features.quiz_integrity'`);
  await db.end();
});

const setSwitch = async (on) => ok(await owner.from('platform_settings').update({ value: on }).eq('key', 'features.quiz_integrity'));
const setIntegrity = async (v) => ok(await teacher.from('assessments').update({ integrity: v }).eq('id', QUIZ));
const start = async () => ok(await student.rpc('start_attempt', { p_assessment: QUIZ }), 'start');
const save = (id, events, answers = {}) => student.rpc('save_progress', { p_attempt: id, p_answers: answers, p_events: events });
const ev = (type, extra = {}) => ({ id: `${type}-${Math.random().toString(36).slice(2, 10)}`, type, at: new Date().toISOString(), seconds: 0, ...extra });
const apply = (c, attempt, kind, reason, events, marks) => c.rpc('apply_penalty', { p_attempt: attempt, p_kind: kind, p_reason: reason, p_events: events, p_marks: marks ?? null });
const score = async (id) => (await db.query(`select score::float s, raw_score::float r from public.assessment_results where attempt_id = $1`, [id])).rows[0];
const REASON = 'Left the quiz for 20 seconds on question 1 and came back with the answer';
let A, B, flagged, shortLeave, network;

test('the penalties table has explicit grants: read through RLS, no direct writes, nothing for visitors', async () => {
  const { rows: [g] } = await db.query(`select has_table_privilege('authenticated', 'public.attempt_penalties', 'select') s,
    has_table_privilege('authenticated', 'public.attempt_penalties', 'insert') i, has_table_privilege('authenticated', 'public.attempt_penalties', 'update') u,
    has_table_privilege('anon', 'public.attempt_penalties', 'select') a`);
  assert.deepEqual(g, { s: true, i: false, u: false, a: false });
});

test('settings are fixed when an attempt starts: switching on, or changing them, only affects new attempts', async () => {
  await setSwitch(false);
  await setIntegrity({ leave_limit: 2, on_limit: 'submit' });
  A = await start();
  await setSwitch(true);
  const r = ok(await save(A, [ev('left', { seconds: 30 }), ev('left', { seconds: 30 }), ev('left', { seconds: 30 })]));
  assert.equal(r.submitted, false, 'an attempt started while off is never submitted at the limit');
  assert.equal(ok(await student.rpc('get_attempt', { p_attempt: A })).integrity, undefined, 'no integrity for it');
  const { rows: [n] } = await db.query(`select count(*)::int n from public.attempt_events where attempt_id = $1`, [A]);
  assert.equal(n.n, 0, 'nothing recorded for it');
  ok(await student.rpc('submit_attempt', { p_attempt: A }));

  await setIntegrity({ leave_limit: 4, on_limit: 'warn' });
  B = await start();
  await setIntegrity({ leave_limit: 1, on_limit: 'submit' });
  const p = ok(await student.rpc('get_attempt', { p_attempt: B }));
  assert.equal(p.integrity.leave_limit, 4, 'a teacher’s change during the quiz does not affect a running attempt');
  assert.equal(p.integrity.on_limit, 'warn');
  const L = ev('left', { seconds: 20, q: 3 }); const S = ev('left', { seconds: 2, q: 1 }); const N = ev('offline', { seconds: 90, q: 99 });
  const r2 = ok(await save(B, [L, S, N, ev('left', { seconds: 25 })], Object.fromEntries(Q.map((q) => [q, { text: 'yes' }]))));
  assert.equal(r2.submitted, false, 'still warn only (its own setting)');
  const { rows } = await db.query(`select id, client_id, question_no, counts from public.attempt_events where attempt_id = $1 order by id`, [B]);
  const by = Object.fromEntries(rows.map((x) => [x.client_id, x]));
  assert.equal(by[L.id].question_no, 3, 'question number recorded');
  assert.equal(by[N.id].question_no, null, 'an impossible question number is dropped');
  [flagged, shortLeave, network] = [Number(by[L.id].id), Number(by[S.id].id), Number(by[N.id].id)];
  ok(await student.rpc('submit_attempt', { p_attempt: B }));
  assert.deepEqual(await score(B), { s: 8, r: null });
});

test('only the assessment’s teachers and admins apply penalties, with a reason and counted flags', async () => {
  denied(await apply(student, B, 'zero', REASON, [flagged]), 'the student cannot');
  denied(await apply(other, B, 'zero', REASON, [flagged]), 'another student cannot');
  denied(await apply(outsider, B, 'zero', REASON, [flagged]), 'another teacher cannot');
  denied(await apply(teacher, B, 'deduct', REASON, [network], 2), 'network events cannot be used');
  denied(await apply(teacher, B, 'deduct', REASON, [shortLeave], 2), 'leaves under 3 seconds cannot be used');
  denied(await apply(teacher, B, 'deduct', REASON, [flagged, network], 2), 'not even mixed in');
  denied(await apply(teacher, B, 'deduct', REASON, [], 2), 'at least one flag');
  denied(await apply(teacher, B, 'deduct', 'Cheated', [flagged], 2), 'a real reason (10+ characters)');
  denied(await apply(teacher, B, 'deduct', REASON, [flagged]), 'deductions need marks');
  denied(await apply(teacher, B, 'deduct', REASON, [flagged], -2), 'marks above 0');
  const other_attempt = await start();
  const { rows: [oe] } = await db.query(`insert into public.attempt_events (attempt_id, type, started_at, seconds, counts) values ($1, 'left', now(), 30, true) returning id`, [other_attempt]);
  denied(await apply(teacher, other_attempt, 'zero', REASON, [Number(oe.id)]), 'not on an attempt still in progress');
  denied(await apply(teacher, B, 'zero', REASON, [Number(oe.id)]), 'flags must belong to this attempt');
  await db.query(`update public.assessment_attempts set status = 'void', submitted_at = now() where id = $1`, [other_attempt]);
  denied(await student.from('attempt_penalties').insert({ attempt_id: B, assessment_id: QUIZ, learner_id: STUDENT, kind: 'zero', reason: REASON }), 'no direct inserts');

  ok(await apply(teacher, B, 'deduct', REASON, [flagged], 3));
  assert.deepEqual(await score(B), { s: 5, r: 8 }, 'marks deducted, marked score kept');
  ok(await apply(teacher, B, 'deduct', REASON, [flagged], 10));
  assert.deepEqual(await score(B), { s: 0, r: 8 }, 'never below zero');
  ok(await apply(owner, B, 'zero', REASON, [flagged]), 'an admin can too');
  denied(await apply(teacher, B, 'zero', REASON, [flagged]), 'zero is already in force');

  // The student sees their own, with the reason; nobody else's.
  assert.equal(ok(await student.from('attempt_penalties').select('reason').eq('attempt_id', B)).length, 3);
  assert.equal(ok(await other.from('attempt_penalties').select('id').eq('attempt_id', B)).length, 0, 'another learner reads none');
  assert.equal(ok(await outsider.from('attempt_penalties').select('id').eq('attempt_id', B)).length, 0, 'another teacher reads none');
  const mine = ok(await student.rpc('get_attempt', { p_attempt: B }));
  assert.equal(mine.penalties.length, 3);
  assert.equal(mine.penalties[0].text, '3 marks deducted');
  assert.equal(mine.penalties[0].created_by_name, undefined, 'staff names are for staff');
  assert.equal(mine.result.raw_score, 8);
  const work = ok(await student.rpc('learner_work')).assessments.find((x) => x.id === QUIZ);
  assert.equal(work.attempts.find((t) => t.id === B).penalties.length, 3, 'the attempts list shows them');
  const { rows: [nt] } = await db.query(`select count(*)::int n, min(body) b from public.notifications where user_id = $1 and type = 'penalty'`, [STUDENT]);
  assert.equal(nt.n, 3, 'the student was notified each time');
  assert.match(nt.b, /Reason: Left the quiz/);
  const flags = ok(await teacher.rpc('attempt_flags', { p_attempt: B }));
  assert.equal(flags.events.length, 4); assert.equal(flags.penalties.length, 3); assert.equal(flags.can_apply, true);
  denied(await outsider.rpc('attempt_flags', { p_attempt: B }), 'another teacher cannot see the details');
  denied(await student.rpc('attempt_flags', { p_attempt: B }), 'the student cannot');
});

test('undo needs a reason, restores the score, and every step is in the audit log', async () => {
  const pens = ok(await teacher.from('attempt_penalties').select('id, kind').eq('attempt_id', B).order('created_at'));
  denied(await teacher.rpc('undo_penalty', { p_penalty: pens[0].id, p_reason: '' }), 'reason required');
  denied(await student.rpc('undo_penalty', { p_penalty: pens[0].id, p_reason: 'I did not cheat, please remove it' }), 'the student cannot undo');
  denied(await outsider.rpc('undo_penalty', { p_penalty: pens[0].id, p_reason: 'Removing this as another teacher' }), 'another teacher cannot');
  for (const p of pens) ok(await teacher.rpc('undo_penalty', { p_penalty: p.id, p_reason: 'Spoke with the student; a phone call came in' }));
  denied(await teacher.rpc('undo_penalty', { p_penalty: pens[0].id, p_reason: 'Spoke with the student; a phone call came in' }), 'only once');
  assert.deepEqual(await score(B), { s: 8, r: null }, 'score back to the marked score');
  const { rows: [au] } = await db.query(`select count(*) filter (where action = 'penalty.apply')::int a, count(*) filter (where action = 'penalty.undo')::int u
    from public.audit_logs where entity_type = 'attempt_penalty' and details ->> 'attempt_id' = $1`, [B]);
  assert.deepEqual(au, { a: 3, u: 3 });
  const { rows: [nt] } = await db.query(`select count(*)::int n from public.notifications where user_id = $1 and type = 'penalty_undone'`, [STUDENT]);
  assert.equal(nt.n, 3);
});

test('"don’t count" and "remove one attempt" penalties, and undoing them', async () => {
  const id = ok(await apply(teacher, B, 'not_counted', REASON, [flagged]));
  assert.equal(await score(B), undefined, 'out of the results');
  const { rows: [t] } = await db.query(`select not_counted from public.assessment_attempts where id = $1`, [B]);
  assert.equal(t.not_counted, true);
  denied(await apply(teacher, B, 'deduct', REASON, [flagged], 1), 'no deduction on an attempt that does not count');
  ok(await teacher.rpc('undo_penalty', { p_penalty: id, p_reason: 'Checked again: the leave was a phone call' }));
  assert.deepEqual(await score(B), { s: 8, r: null }, 'counted again');

  // 3 attempts used (A, B and the voided one) of 5.
  const allowed = async () => ok(await teacher.rpc('assessment_results_overview', { p_assessment: QUIZ })).find((x) => x.attempt_id === B).allowed_attempts;
  ok(await apply(teacher, B, 'remove_attempt', REASON, [flagged]));
  assert.equal(await allowed(), 4);
  ok(await apply(teacher, B, 'remove_attempt', REASON, [flagged]));
  assert.equal(await allowed(), 3);
  denied(await apply(teacher, B, 'remove_attempt', REASON, [flagged]), 'no attempts left to remove');
  denied(await student.rpc('start_attempt', { p_assessment: QUIZ }), 'the student cannot start another');
  const work = ok(await student.rpc('learner_work')).assessments.find((x) => x.id === QUIZ);
  assert.equal(work.removed_attempts, 2);
  const pens = ok(await teacher.from('attempt_penalties').select('id').eq('attempt_id', B).eq('kind', 'remove_attempt').is('undone_at', null));
  ok(await teacher.rpc('undo_penalty', { p_penalty: pens[0].id, p_reason: 'One attempt given back after talking' }));
  assert.equal(await allowed(), 4);
});

test('switched off: penalties stay in force, teachers cannot add new ones, admins can, undo still works', async () => {
  ok(await apply(teacher, B, 'deduct', REASON, [flagged], 2));
  await setSwitch(false);
  assert.deepEqual(await score(B), { s: 6, r: 8 }, 'still in force');
  denied(await apply(teacher, B, 'deduct', REASON, [flagged], 1), 'teachers need the switch on');
  assert.equal(ok(await teacher.rpc('attempt_flags', { p_attempt: B })).can_apply, false);
  const id = ok(await apply(owner, B, 'deduct', REASON, [flagged], 1), 'admins can');
  assert.deepEqual(await score(B), { s: 5, r: 8 });
  ok(await teacher.rpc('undo_penalty', { p_penalty: id, p_reason: 'Applied by mistake, removing it again' }));
  assert.deepEqual(await score(B), { s: 6, r: 8 });
  assert.equal(ok(await student.rpc('get_attempt', { p_attempt: B })).penalties.filter((p) => !p.undone_at).length, 2, 'the student still sees them');
});

test('before results are released the student sees the penalty and reason, but no marks; after release, both', async () => {
  await setSwitch(true);
  await db.query(`update public.assessments set results_visibility = 'manual', results_released = false where id = $1`, [QUIZ]);
  await db.query(`update public.assessment_attempts set status = 'void', submitted_at = now() where assessment_id = $1 and status = 'in_progress'`, [QUIZ]);
  await db.query(`update public.attempt_penalties set undone_at = now(), undo_reason = 'Reset for the release test' where assessment_id = $1 and undone_at is null`, [QUIZ]);
  await db.query(`select private.refresh_result($1)`, [B]);
  ok(await apply(teacher, B, 'deduct', REASON, [flagged], 2));

  const before = ok(await student.rpc('get_attempt', { p_attempt: B }));
  assert.equal(before.released, false);
  assert.equal(before.result, null, 'no score, no mark before the penalty');
  assert.ok(before.questions.every((q) => q.awarded_marks === undefined), 'no marks per question');
  const pen = before.penalties.filter((p) => !p.undone_at);
  assert.equal(pen.length, 1); assert.equal(pen[0].reason, REASON);
  assert.equal(pen[0].text, 'Penalty on your marks (shown when results are released)', 'not even the number of marks deducted');
  assert.equal(pen[0].marks, undefined);
  assert.equal(ok(await student.from('attempt_penalties').select('marks').eq('attempt_id', B)).length, 0, 'the penalties table holds marks, so no direct read before release');
  assert.equal(ok(await student.from('assessment_results').select('score, raw_score').eq('attempt_id', B)).length, 0, 'the results row is not readable');
  const work = ok(await student.rpc('learner_work')).assessments.find((x) => x.id === QUIZ);
  assert.equal(work.best, null, 'no best score in the work list');
  const wp = work.attempts.find((t) => t.id === B).penalties[0];
  assert.equal(wp.reason, REASON, 'the penalty and reason are in the attempts list');
  assert.equal(wp.marks, null); assert.doesNotMatch(wp.text, /\d/);
  const { rows: [nt] } = await db.query(`select body from public.notifications where user_id = $1 and type = 'penalty' order by created_at desc limit 1`, [STUDENT]);
  assert.doesNotMatch(nt.body, /\d+\s*\/\s*\d+|%/, 'the notification has no score');
  assert.match(nt.body, /^Penalty on your marks \(shown when results are released\)\. Reason: /, 'nor the marks deducted');
  // "Scored as zero" would give the mark away too.
  const z = ok(await apply(teacher, B, 'zero', REASON, [flagged]));
  assert.ok(ok(await student.rpc('get_attempt', { p_attempt: B })).penalties.filter((p) => !p.undone_at).every((p) => !/zero|\d/.test(p.text)));
  assert.equal(ok(await teacher.rpc('attempt_flags', { p_attempt: B })).penalties.find((p) => p.id === z).text, 'Attempt scored as zero', 'teachers see everything');
  ok(await teacher.rpc('undo_penalty', { p_penalty: z, p_reason: 'Only the deduction is meant to stay' }));

  ok(await teacher.rpc('release_results', { p_assessment: QUIZ }));
  const after = ok(await student.rpc('get_attempt', { p_attempt: B }));
  assert.equal(after.released, true);
  assert.deepEqual([Number(after.result.score), Number(after.result.raw_score)], [6, 8], 'released: score and the mark before the penalty');
  assert.equal(after.penalties.filter((p) => !p.undone_at)[0].text, '2 marks deducted', 'and the marks deducted');
  assert.ok(ok(await student.from('attempt_penalties').select('marks').eq('attempt_id', B)).length > 0, 'direct read allowed once released');
  await db.query(`update public.assessments set results_visibility = 'immediate' where id = $1`, [QUIZ]);
});

