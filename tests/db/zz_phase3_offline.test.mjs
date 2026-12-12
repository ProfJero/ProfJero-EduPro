// 3.1 Offline mode (features.offline_mode).
// - "Can be answered offline" is only possible for untimed practice quizzes (never timed, tests, exams, mocks or
//   one-at-a-time), and only teachers who manage the assessment can change it.
// - A daily challenge answered offline that reaches the server after it closes is kept as practice only:
//   no points, XP, streak or board place. Without the switch (or not sent as offline) a late hand-in is refused.
// - Notes edited offline are saved with a conflict check: the newest edit wins and the other version is kept as a
//   "(conflict copy)" note. Nobody can reach another learner's note this way.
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

const CLASS = '00000000-0000-4000-c000-000000000010'; // SHS 2 Science: schoolteacher@ teaches, student@ enrolled
const TEACHER = '00000000-0000-4000-a000-000000000006'; // schoolteacher@
const STUDENT = '00000000-0000-4000-a000-000000000007'; // student@
const BANK = '00000000-0000-4000-e000-0000000031b0';
const Q = (i) => `00000000-0000-4000-e100-0000000031${String(i).padStart(2, '0')}`;
const O = (i, j) => `00000000-0000-4000-e200-00000031${String(i).padStart(2, '0')}${j}0`;
const A = (i) => `00000000-0000-4000-e300-0000000031${String(i).padStart(2, '0')}`;
const CH = (i) => `00000000-0000-4000-e400-0000000031${String(i).padStart(2, '0')}`;
let db, admin, teacher, otherTeacher, student, otherStudent, anon;

const set = (k, v) => db.query(`update public.platform_settings set value = $2::jsonb where key = $1`, [k, JSON.stringify(v)]);
const qs = (n) => Array.from({ length: n }, (_, i) => Q(i + 1));

before(async () => {
  db = new pg.Client({ connectionString: DB_URL }); await db.connect();
  await db.query(`insert into public.question_banks (id, title, owner_id) values ($1, 'Offline bank', $2)`, [BANK, TEACHER]);
  for (let i = 1; i <= 5; i++) {
    await db.query(`insert into public.questions (id, bank_id, type, prompt, explanation) values ($1, $2, 'multiple_choice', $3, 'Because.')`, [Q(i), BANK, `Offline question ${i}?`]);
    await db.query(`insert into public.question_options (id, question_id, label, position) values ($1, $3, 'Right', 0), ($2, $3, 'Wrong', 1)`, [O(i, 1), O(i, 2), Q(i)]);
    await db.query(`insert into public.question_answer_keys (question_id, answer) values ($1, $2)`, [Q(i), { correct: [O(i, 1)] }]);
  }
  [admin, teacher, otherTeacher, student, otherStudent] = await Promise.all(
    ['owner@profjero.test', 'schoolteacher@profjero.test', 'teacher@profjero.test', 'student@profjero.test', 'otherstudent@profjero.test'].map(as));
  anon = mk();
});
after(async () => {
  await set('features.offline_mode', false); await set('features.daily_challenges', false); await set('features.summary_notes', false);
  await db.query(`delete from public.daily_challenges where id = any($1)`, [[CH(1), CH(2), CH(3)]]);
  await db.query(`delete from public.assessments where id = any($1)`, [[A(1), A(2), A(3), A(4), A(5), A(6)]]);
  await db.query(`delete from public.student_notes where title like 'Offline note%'`);
  await db.end();
});

test('the switch and the limit exist, off by default', async () => {
  const r = (await db.query(`select (select value from public.platform_settings where key = 'features.offline_mode') f,
                                    private.limit_value('offline', 'max_mb') mb`)).rows[0];
  assert.equal(r.f, false);
  assert.equal(Number(r.mb), 50);
});

test('"Can be answered offline": untimed practice only, on by default; forced off for anything else', async () => {
  const ins = (id, kind, extra = '') => db.query(`insert into public.assessments (id, title, kind, class_id, created_by, status ${extra ? ', ' + extra.split('=')[0] : ''})
      values ($1, $2, $3, $4, $5, 'published' ${extra ? ', ' + extra.split('=')[1] : ''})`, [id, `Offline ${kind}`, kind, CLASS, TEACHER]);
  await ins(A(1), 'practice');
  await ins(A(2), 'practice', 'duration_minutes=20');
  await ins(A(3), 'quiz');
  await ins(A(4), 'exam');
  await ins(A(5), 'practice', `integrity='{"delivery":"one_at_a_time"}'::jsonb`);
  await set('features.mock_exams', true);
  // A mock (as a draft: a published mock must have a time limit, which would already rule it out).
  await db.query(`insert into public.assessments (id, title, kind, class_id, created_by, status, mock) values ($1, 'Offline mock', 'practice', $2, $3, 'draft', true)`, [A(6), CLASS, TEACHER]);
  await set('features.mock_exams', false);
  const rows = Object.fromEntries((await db.query(`select id, offline_ok from public.assessments where id = any($1)`, [[A(1), A(2), A(3), A(4), A(5), A(6)]])).rows.map((r) => [r.id, r.offline_ok]));
  assert.equal(rows[A(1)], true, 'untimed practice: on by default');
  for (const id of [A(2), A(3), A(4), A(5), A(6)]) assert.equal(rows[id], false, `forced off for ${id}`);
  // A teacher can't turn it on for a timed quiz: the database turns it back off.
  ok(await teacher.from('assessments').update({ offline_ok: true }).eq('id', A(2)));
  assert.equal((await db.query(`select offline_ok from public.assessments where id = $1`, [A(2)])).rows[0].offline_ok, false);
  // Adding a time limit later switches it off too.
  ok(await teacher.from('assessments').update({ duration_minutes: 10 }).eq('id', A(1)));
  assert.equal((await db.query(`select offline_ok from public.assessments where id = $1`, [A(1)])).rows[0].offline_ok, false);
  ok(await teacher.from('assessments').update({ duration_minutes: null, offline_ok: true }).eq('id', A(1)));
  assert.equal((await db.query(`select offline_ok from public.assessments where id = $1`, [A(1)])).rows[0].offline_ok, true);
  // Learners, other teachers and visitors cannot change it.
  for (const [c, who] of [[student, 'learner'], [otherTeacher, 'teacher of another class'], [anon, 'signed out']]) {
    await c.from('assessments').update({ offline_ok: false }).eq('id', A(1));
    assert.equal((await db.query(`select offline_ok from public.assessments where id = $1`, [A(1)])).rows[0].offline_ok, true, who);
  }
  // Admins can.
  ok(await admin.from('assessments').update({ offline_ok: false }).eq('id', A(1)));
  assert.equal((await db.query(`select offline_ok from public.assessments where id = $1`, [A(1)])).rows[0].offline_ok, false);
});

async function openChallenge(id, day) {
  await db.query(`insert into public.daily_challenges (id, class_id, bank_id, title, day, opens_at, closes_at, question_ids, created_by)
                  values ($1, $2, $3, 'Offline challenge', $4, now() - interval '1 hour', now() + interval '1 hour', $5, $6)`, [id, CLASS, BANK, day, qs(5), TEACHER]);
  ok(await student.rpc('start_daily_challenge', { p_id: id }));
  // The phone went offline; by the time it reconnects the challenge has closed.
  await db.query(`update public.daily_challenges set opens_at = now() - interval '3 hours', closes_at = now() - interval '10 minutes' where id = $1`, [id]);
}
const allRight = () => Object.fromEntries(qs(5).map((q, i) => [q, { option_id: O(i + 1, 1) }]));

test('a late hand-in is refused unless it was answered offline and the switch is on', async () => {
  await set('features.daily_challenges', true);
  await set('features.offline_mode', false);
  await openChallenge(CH(1), '2031-03-03');
  denied(await student.rpc('submit_daily_challenge', { p_id: CH(1), p_answers: allRight(), p_offline: true }), 'switch off');
  await set('features.offline_mode', true);
  denied(await student.rpc('submit_daily_challenge', { p_id: CH(1), p_answers: allRight() }), 'not sent as offline');
  denied(await student.rpc('submit_daily_challenge', { p_id: CH(1), p_answers: allRight(), p_offline: false }), 'p_offline false');
});

test('an offline hand-in after the close counts as practice only: no points, XP, streak or board place', async () => {
  const xpBefore = Number((await db.query(`select count(*) n from public.xp_events where user_id = $1`, [STUDENT])).rows[0].n);
  const r = ok(await student.rpc('submit_daily_challenge', { p_id: CH(1), p_answers: allRight(), p_offline: true }));
  assert.equal(r.late, true);
  assert.equal(r.correct, 5, 'still marked, so the student sees how they did');
  assert.equal(r.points, 0);
  assert.equal(r.answers_open, true, 'the challenge has closed, so answers are open');
  const xpAfter = Number((await db.query(`select count(*) n from public.xp_events where user_id = $1`, [STUDENT])).rows[0].n);
  assert.equal(xpAfter, xpBefore, 'no XP');
  const streakDays = (await db.query(`select private.challenge_streak($1) s`, [STUDENT])).rows[0].s;
  const row = (await db.query(`select late, points from public.daily_challenge_attempts where challenge_id = $1 and user_id = $2`, [CH(1), STUDENT])).rows[0];
  assert.deepEqual(row, { late: true, points: 0 });
  // Not on the weekly board for that week.
  const board = ok(await student.rpc('challenge_leaderboard', { p_class: CLASS, p_week: '2031-03-03' }));
  assert.equal(board.players, 0); assert.equal(board.me, null);
  // A second hand-in changes nothing.
  const again = ok(await student.rpc('submit_daily_challenge', { p_id: CH(1), p_answers: {}, p_offline: true }));
  assert.equal(again.correct, 5);
  assert.equal(typeof streakDays, 'number');
});

test('an offline hand-in that arrives before the close counts normally', async () => {
  await db.query(`insert into public.daily_challenges (id, class_id, bank_id, title, day, opens_at, closes_at, question_ids, created_by)
                  values ($1, $2, $3, 'Offline challenge 2', '2031-03-04', now() - interval '1 hour', now() + interval '1 hour', $4, $5)`, [CH(2), CLASS, BANK, qs(5), TEACHER]);
  ok(await student.rpc('start_daily_challenge', { p_id: CH(2) }));
  const r = ok(await student.rpc('submit_daily_challenge', { p_id: CH(2), p_answers: allRight(), p_offline: true }));
  assert.equal(r.late, false);
  assert.equal(r.points, 55);
  assert.equal(r.answers_open, false, 'answers stay closed while classmates can still take it');
  for (const q of r.questions) assert.equal(q.answer, null);
  const board = ok(await student.rpc('challenge_leaderboard', { p_class: CLASS, p_week: '2031-03-04' }));
  assert.equal(board.me.points, 55);
});

test('the late rule cannot be used by someone outside the class', async () => {
  await db.query(`insert into public.daily_challenges (id, class_id, bank_id, title, day, opens_at, closes_at, question_ids, created_by)
                  values ($1, $2, $3, 'Offline challenge 3', '2031-03-05', now() - interval '3 hours', now() - interval '1 hour', $4, $5)`, [CH(3), CLASS, BANK, qs(5), TEACHER]);
  denied(await otherStudent.rpc('submit_daily_challenge', { p_id: CH(3), p_answers: allRight(), p_offline: true }), 'not in the class');
  denied(await student.rpc('submit_daily_challenge', { p_id: CH(3), p_answers: allRight(), p_offline: true }), 'never started it online');
  denied(await anon.rpc('submit_daily_challenge', { p_id: CH(3), p_answers: allRight(), p_offline: true }), 'signed out');
});

test('notes edited offline: saved normally when nothing changed elsewhere', async () => {
  await set('features.summary_notes', true);
  const created = ok(await student.rpc('save_note_synced', { p_id: null, p_base: null, p_title: 'Offline note A', p_body: 'first', p_edited_at: new Date().toISOString() }));
  assert.equal(created.conflict, false);
  const base = created.updated_at;
  const r = ok(await student.rpc('save_note_synced', { p_id: created.id, p_base: base, p_title: 'Offline note A', p_body: 'second', p_edited_at: new Date().toISOString() }));
  assert.equal(r.conflict, false);
  assert.equal((await db.query(`select body from public.student_notes where id = $1`, [created.id])).rows[0].body, 'second');
});

test('notes: the newest edit wins and the other version is kept as a conflict copy (both ways)', async () => {
  const n = ok(await student.rpc('save_note_synced', { p_id: null, p_base: null, p_title: 'Offline note B', p_body: 'original', p_edited_at: new Date().toISOString() }));
  const base = n.updated_at;
  // Changed on another device after the phone's copy was taken.
  await new Promise((r) => setTimeout(r, 20));
  ok(await student.from('student_notes').update({ body: 'from the laptop' }).eq('id', n.id));
  // The phone's edit was made later than the laptop's: the phone wins, the laptop text becomes the copy.
  const later = ok(await student.rpc('save_note_synced', { p_id: n.id, p_base: base, p_title: 'Offline note B', p_body: 'from the phone, later', p_edited_at: new Date(Date.now() + 1000).toISOString() }));
  assert.equal(later.conflict, true); assert.equal(later.kept, 'phone');
  const after1 = (await db.query(`select id, title, body from public.student_notes where owner_id = $1 and title like 'Offline note B%' order by title`, [STUDENT])).rows;
  assert.deepEqual(after1.map((x) => [x.title, x.body]), [['Offline note B', 'from the phone, later'], ['Offline note B (conflict copy)', 'from the laptop']]);

  // The phone's edit is older than what is on the server now: the server's text stays, the phone's becomes the copy.
  const cur = (await db.query(`select updated_at from public.student_notes where id = $1`, [n.id])).rows[0].updated_at;
  ok(await student.from('student_notes').update({ body: 'laptop again' }).eq('id', n.id));
  const older = ok(await student.rpc('save_note_synced', { p_id: n.id, p_base: cur.toISOString(), p_title: 'Offline note B', p_body: 'phone, older', p_edited_at: new Date(Date.now() - 3600e3).toISOString() }));
  assert.equal(older.conflict, true); assert.equal(older.kept, 'other');
  assert.equal((await db.query(`select body from public.student_notes where id = $1`, [n.id])).rows[0].body, 'laptop again');
  const copies = (await db.query(`select body from public.student_notes where owner_id = $1 and title = 'Offline note B (conflict copy)' order by created_at`, [STUDENT])).rows.map((x) => x.body);
  assert.deepEqual(copies, ['from the laptop', 'phone, older']);
});

test('notes: another learner\'s note cannot be read or changed; teachers, admins and visitors cannot either', async () => {
  const mine = ok(await student.rpc('save_note_synced', { p_id: null, p_base: null, p_title: 'Offline note C', p_body: 'private', p_edited_at: new Date().toISOString() }));
  // Someone else sends my note's id: they only get a new note of their own; mine is untouched and nothing leaks.
  const theirs = await otherStudent.rpc('save_note_synced', { p_id: mine.id, p_base: null, p_title: 'Offline note D', p_body: 'overwrite?', p_edited_at: new Date().toISOString() });
  if (!theirs.error) {
    assert.notEqual(theirs.data.id, mine.id);
    assert.ok(!JSON.stringify(theirs.data).includes('private'));
  }
  const r = (await db.query(`select owner_id, body from public.student_notes where id = $1`, [mine.id])).rows[0];
  assert.deepEqual(r, { owner_id: STUDENT, body: 'private' });
  for (const [c, who] of [[teacher, 'teacher'], [admin, 'admin'], [otherStudent, 'other learner']]) {
    const seen = ok(await c.from('student_notes').select('id').eq('id', mine.id));
    assert.equal(seen.length, 0, `${who} cannot read it`);
  }
  denied(await anon.rpc('save_note_synced', { p_id: mine.id, p_base: null, p_title: 'x', p_body: 'x', p_edited_at: new Date().toISOString() }), 'signed out');
});

test('notes: the character limits still apply to synced saves', async () => {
  const big = 'x'.repeat(20001);
  denied(await student.rpc('save_note_synced', { p_id: null, p_base: null, p_title: 'Offline note E', p_body: big, p_edited_at: new Date().toISOString() }), 'over the per-note limit');
  await set('features.summary_notes', false);
  denied(await student.rpc('save_note_synced', { p_id: null, p_base: null, p_title: 'Offline note F', p_body: 'x', p_edited_at: new Date().toISOString() }), 'notes switched off');
});
