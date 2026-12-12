// 2.1 Daily challenges (features.daily_challenges) and challenge emails (features.challenge_email).
// Teachers schedule; students in the class take it once and see their result; nothing reaches the gradebook.
// Weekly board: top 10 + own position, "First I." names, Hide my name. Emails: opt-in + confirm, one-click
// unsubscribe, class switch, daily cap with fair rotation; the queue is private.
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

const SCHOOL = '00000000-0000-4000-b000-000000000001';
const CLASS = '00000000-0000-4000-c000-000000000010'; // SHS 2 Science: schoolteacher@ teaches, student@ enrolled
const STUDENT = '00000000-0000-4000-a000-000000000007';
const STUDENT2 = '00000000-0000-4000-a000-000000000003'; // learner@, added to the class here
const BANK = '00000000-0000-4000-e000-0000000021b0';
const Q = (i) => `00000000-0000-4000-e100-0000000021${String(i).padStart(2, '0')}`;
const O = (i, j) => `00000000-0000-4000-e200-00000021${String(i).padStart(2, '0')}${j}0`;
const ESSAY = '00000000-0000-4000-e100-0000000021ee';
let db, admin, teacher, otherTeacher, student, student2, outsider, anon, chId;

const set = (k, v) => db.query(`update public.platform_settings set value = $2::jsonb where key = $1`, [k, JSON.stringify(v)]);

before(async () => {
  db = new pg.Client({ connectionString: DB_URL }); await db.connect();
  await db.query(`insert into public.question_banks (id, title, owner_id, school_id) values ($1, 'Science bank', '00000000-0000-4000-a000-000000000006', $2)`, [BANK, SCHOOL]);
  for (let i = 1; i <= 7; i++) {
    await db.query(`insert into public.questions (id, bank_id, type, prompt, explanation) values ($1, $2, 'multiple_choice', $3, 'Because.')`, [Q(i), BANK, `Question ${i}?`]);
    await db.query(`insert into public.question_options (id, question_id, label, position) values ($1, $3, 'Right', 0), ($2, $3, 'Wrong', 1)`, [O(i, 1), O(i, 2), Q(i)]);
    await db.query(`insert into public.question_answer_keys (question_id, answer) values ($1, $2)`, [Q(i), { correct: [O(i, 1)] }]);
  }
  await db.query(`insert into public.questions (id, bank_id, type, prompt) values ($1, $2, 'essay', 'Explain photosynthesis')`, [ESSAY, BANK]);
  await db.query(`insert into public.school_memberships (school_id, user_id, role, status) values ($1, $2, 'student', 'active') on conflict do nothing`, [SCHOOL, STUDENT2]);
  await db.query(`insert into public.class_enrolments (class_id, user_id) values ($1, $2) on conflict do nothing`, [CLASS, STUDENT2]);
  await db.query(`insert into private.app_config (key, value) values ('api_url', 'http://127.0.0.1:9'), ('worker_secret', 'test-secret-0123456789abcdef-xyz') on conflict (key) do nothing`);
  [admin, teacher, otherTeacher, student, student2, outsider] = await Promise.all(
    ['owner@profjero.test', 'schoolteacher@profjero.test', 'teacher@profjero.test', 'student@profjero.test', 'learner@profjero.test', 'otherstudent@profjero.test'].map(as));
  anon = mk();
});
after(async () => {
  await set('features.daily_challenges', false); await set('features.challenge_email', false);
  await db.query(`update public.platform_settings set value = '{}' where key = 'limits.email'`);
  await db.query(`delete from private.app_config where key in ('api_url', 'worker_secret') and value in ('http://127.0.0.1:9', 'test-secret-0123456789abcdef-xyz')`);
  await db.end();
});

const today = async () => (await db.query(`select private.accra_today()::text d`)).rows[0].d;
const qs = (n) => Array.from({ length: n }, (_, i) => Q(i + 1));

test('switched off: nothing can be scheduled or seen', async () => {
  denied(await teacher.rpc('schedule_daily_challenge', { p_class: CLASS, p_day: await today(), p_title: 'Warm-up', p_question_ids: qs(5) }));
  const m = ok(await student.rpc('my_daily_challenges'));
  assert.equal(m.enabled, false);
});

test('only the class teacher schedules, with 5–10 auto-marked questions from their banks', async () => {
  await set('features.daily_challenges', true);
  const args = { p_class: CLASS, p_day: await today(), p_title: 'Warm-up', p_question_ids: qs(5), p_bank: BANK, p_opens: '00:00', p_closes: '23:59' };
  denied(await student.rpc('schedule_daily_challenge', args), 'learner');
  denied(await otherTeacher.rpc('schedule_daily_challenge', args), 'teacher of another class');
  denied(await teacher.rpc('schedule_daily_challenge', { ...args, p_question_ids: qs(4) }), 'too few');
  denied(await teacher.rpc('schedule_daily_challenge', { ...args, p_question_ids: [...qs(4), ESSAY] }), 'essay cannot be auto-marked');
  denied(await teacher.rpc('schedule_daily_challenge', { ...args, p_question_ids: [...qs(4), '00000000-0000-4000-e100-000000000001'] }), 'question from someone else\'s bank');
  chId = ok(await teacher.rpc('schedule_daily_challenge', args));
  const n = ok(await teacher.rpc('fill_daily_challenges', { p_class: CLASS, p_bank: BANK, p_start: await today(), p_days: 3, p_count: 5 }));
  assert.equal(n, 3, 'three more days filled, today kept');
  const list = ok(await teacher.rpc('class_daily_challenges', { p_class: CLASS }));
  assert.equal(list.challenges.length, 4);
  // admins can manage too; no direct table writes for anyone
  ok(await admin.rpc('class_daily_challenges', { p_class: CLASS }));
  denied(await teacher.from('daily_challenges').insert({ class_id: CLASS, title: 'x', day: '2030-01-01', opens_at: new Date().toISOString(), closes_at: new Date(Date.now() + 3600e3).toISOString(), question_ids: qs(5) }));
});

test('students in the class see today\'s challenge; others do not; questions come without answers', async () => {
  const m = ok(await student.rpc('my_daily_challenges'));
  assert.equal(m.today.length, 1); assert.equal(m.today[0].open, true);
  denied(await outsider.rpc('start_daily_challenge', { p_id: chId }), 'not in the class');
  const out = ok(await outsider.from('daily_challenges').select('id'));
  assert.equal(out.length, 0);
  const future = ok(await student.from('daily_challenges').select('id, day'));
  assert.equal(future.length, 1, 'later days stay hidden until they open');
  const s = ok(await student.rpc('start_daily_challenge', { p_id: chId }));
  assert.equal(s.questions.length, 5);
  assert.ok(!JSON.stringify(s).includes('"correct"'), 'no answer key before handing in');
  denied(await student.from('question_answer_keys').select('*').eq('question_id', Q(1)).single(), 'keys are not readable');
});

test('submitting marks on the server, once; practice only (nothing in the gradebook)', async () => {
  const before = (await db.query(`select (select count(*) from public.assessment_attempts) a, (select count(*) from public.score_entries) g`)).rows[0];
  const answers = Object.fromEntries(qs(5).map((q, i) => [q, { option_id: i < 4 ? O(i + 1, 1) : O(i + 1, 2) }]));
  const r = ok(await student.rpc('submit_daily_challenge', { p_id: chId, p_answers: answers }));
  assert.equal(r.correct, 4); assert.equal(r.total, 5); assert.equal(r.points, 40);
  assert.equal(r.questions[4].correct, false, 'right or wrong is shown at once');
  // Answers and explanations stay on the server while classmates can still take it.
  assert.equal(r.answers_open, false);
  for (const q of r.questions) { assert.equal(q.answer, null, 'no correct answer before close'); assert.equal(q.explanation, null, 'no explanation before close'); }
  assert.ok(!JSON.stringify(ok(await student.rpc('start_daily_challenge', { p_id: chId }))).includes('"answer":{'), 'not via reopening either');
  assert.ok(!JSON.stringify(ok(await student.rpc('daily_challenge_result', { p_id: chId }))).includes('Because.'), 'not via the result call');
  const again = ok(await student.rpc('submit_daily_challenge', { p_id: chId, p_answers: Object.fromEntries(qs(5).map((q, i) => [q, { option_id: O(i + 1, 1) }])) }));
  assert.equal(again.correct, 4, 'second hand-in changes nothing');
  ok(await student2.rpc('start_daily_challenge', { p_id: chId }));
  ok(await student2.rpc('submit_daily_challenge', { p_id: chId, p_answers: Object.fromEntries(qs(5).map((q, i) => [q, { option_id: O(i + 1, 1) }])) }));
  const after = (await db.query(`select (select count(*) from public.assessment_attempts) a, (select count(*) from public.score_entries) g`)).rows[0];
  assert.deepEqual(after, before, 'no assessment attempts or grades created');
  // a student cannot read a classmate's attempt; the teacher can
  const mine = ok(await student.from('daily_challenge_attempts').select('user_id'));
  assert.deepEqual(mine.map((x) => x.user_id), [STUDENT]);
  const all = ok(await teacher.from('daily_challenge_attempts').select('user_id').eq('challenge_id', chId));
  assert.equal(all.length, 2);
  assert.ok(ok(await student.rpc('my_daily_challenges')).streak >= 1);
});

test('after the challenge closes, answers and explanations open', async () => {
  const saved = (await db.query(`select opens_at, closes_at from public.daily_challenges where id = $1`, [chId])).rows[0];
  await db.query(`update public.daily_challenges set opens_at = now() - interval '2 hours', closes_at = now() - interval '1 minute' where id = $1`, [chId]);
  try {
    const r = ok(await student.rpc('daily_challenge_result', { p_id: chId }));
    assert.equal(r.answers_open, true);
    assert.deepEqual(r.questions[4].answer, { correct: [O(5, 1)] });
    assert.equal(r.questions[4].explanation, 'Because.');
  } finally {
    await db.query(`update public.daily_challenges set opens_at = $2, closes_at = $3 where id = $1`, [chId, saved.opens_at, saved.closes_at]);
  }
});

test('weekly board: top 10 + own position, short names, Hide my name', async () => {
  const b = ok(await student.rpc('challenge_leaderboard', { p_class: CLASS }));
  assert.equal(b.players, 2);
  assert.deepEqual(b.top.map((x) => x.name), ['Kwame O.', 'Kofi A. (you)']);
  assert.equal(b.me.rank, 2);
  ok(await student2.rpc('set_hide_name', { p_hide: true }));
  const b2 = ok(await student.rpc('challenge_leaderboard', { p_class: CLASS }));
  assert.equal(b2.top[0].name, 'Hidden name');
  assert.ok(!JSON.stringify(b2).includes('Owusu'), 'no surnames on the board');
  const own = ok(await student2.rpc('challenge_leaderboard', { p_class: CLASS }));
  assert.equal(own.top[0].name, 'Kwame O. (you)');
  const t = ok(await teacher.rpc('challenge_leaderboard', { p_class: CLASS }));
  assert.equal(t.top[0].name, 'Kwame O.'); assert.equal(t.top[0].hidden, true);
  denied(await outsider.rpc('challenge_leaderboard', { p_class: CLASS }));
  denied(await student.from('learner_prefs').select('*').eq('user_id', STUDENT2).single(), 'prefs are private');
});

test('emails: opt-in sends a confirmation; confirm and one-click unsubscribe work with tokens only', async () => {
  denied(await student.rpc('set_challenge_email', { p_on: true }), 'challenge_email switched off');
  await set('features.challenge_email', true);
  await db.query(`insert into public.platform_settings (key, value) values ('limits.email', '{"enabled": true}') on conflict (key) do update set value = excluded.value`);
  const r = ok(await student.rpc('set_challenge_email', { p_on: true }));
  assert.equal(r.status, 'pending');
  denied(await student.rpc('set_challenge_email', { p_on: true }), 'no second confirmation within 10 minutes');
  const row = (await db.query(`select id, token, status from private.email_outbox where user_id = $1 and kind = 'confirm'`, [STUDENT])).rows[0];
  assert.equal(row.status, 'sending', 'handed to the worker straight away');
  denied(await student.schema('private').from('email_outbox').select('*'), 'queue is private');
  assert.equal(ok(await anon.rpc('email_confirm', { p_token: 'x'.repeat(32) })).ok, false);
  assert.equal(ok(await anon.rpc('email_confirm', { p_token: row.token })).ok, true);
  assert.equal(ok(await student.rpc('my_challenge_email')).status, 'on');
  assert.equal(ok(await anon.rpc('email_confirm', { p_token: row.token })).ok, false, 'token works once');
  // the worker reports back with the shared secret only
  denied(await anon.rpc('email_report', { p_secret: 'wrong-secret-wrong-secret', p_results: [{ id: row.id, ok: true }] }));
  ok(await anon.rpc('email_report', { p_secret: 'test-secret-0123456789abcdef-xyz', p_results: [{ id: row.id, ok: true }] }));
  const tok = (await db.query(`select private.unsubscribe_token($1) t`, [STUDENT])).rows[0].t;
  const forged = tok.slice(0, 32) + '0'.repeat(32);
  assert.equal(ok(await anon.rpc('email_unsubscribe', { p_token: forged })).ok, false);
  assert.equal(ok(await anon.rpc('email_unsubscribe', { p_token: tok })).ok, true);
  assert.equal(ok(await student.rpc('my_challenge_email')).status, 'off');
});

test('daily emails: class switch, cap and fair rotation; teacher-only switch', async () => {
  // both students confirmed
  for (const u of [STUDENT, STUDENT2]) {
    await db.query(`insert into public.learner_prefs (user_id, challenge_email, email_confirmed_at) values ($1, 'on', now())
                    on conflict (user_id) do update set challenge_email = 'on', email_confirmed_at = now()`, [u]);
  }
  await db.query(`update public.learner_prefs set last_emailed_at = now() - interval '1 day' where user_id = $1`, [STUDENT]);
  await db.query(`update public.learner_prefs set last_emailed_at = now() - interval '3 days' where user_id = $1`, [STUDENT2]);
  denied(await student.rpc('set_class_challenge_emails', { p_class: CLASS, p_on: false }), 'learners cannot');
  ok(await teacher.rpc('set_class_challenge_emails', { p_class: CLASS, p_on: false }));
  await db.query(`select private.challenge_tick()`);
  let n = (await db.query(`select count(*)::int n from private.email_outbox where kind = 'challenge'`)).rows[0].n;
  assert.equal(n, 0, 'class switched off: no challenge emails');
  ok(await teacher.rpc('set_class_challenge_emails', { p_class: CLASS, p_on: true }));
  // cap: one more email allowed today -> the student emailed least recently goes first
  const used = (await db.query(`select private.email_sent_today() n`)).rows[0].n;
  await db.query(`update public.platform_settings set value = $1 where key = 'limits.email'`, [{ enabled: true, platform_day: used + 1 }]);
  await db.query(`select private.challenge_tick()`);
  const rows = (await db.query(`select user_id from private.email_outbox where kind = 'challenge'`)).rows;
  assert.deepEqual(rows.map((x) => x.user_id), [STUDENT2]);
  await db.query(`select private.challenge_tick()`);
  n = (await db.query(`select count(*)::int n from private.email_outbox where kind = 'challenge'`)).rows[0].n;
  assert.equal(n, 1, 'cap reached: nothing more queued, and never twice a day');
  // the message has an unsubscribe link and says practice only
  const msg = (await db.query(`select private.email_message(o) m from private.email_outbox o where kind = 'challenge'`)).rows[0].m;
  assert.match(msg.text, /do not count towards your grades/);
  // deliverability: one greeting, one sentence, one button, no other links but unsubscribe, no images, plain subject
  assert.match(msg.text, /^Hi \S+,\n\nYour (\S+ )?daily challenge is open until \d\d:\d\d today: \d+ short practice questions/);
  assert.match(msg.subject, /^Today's (\S+ )?challenge is open$/);
  assert.doesNotMatch(msg.subject, /[!]|[A-Z]{3,}|\p{Extended_Pictographic}/u);
  const hrefs = [...msg.html.matchAll(/href="([^"]+)"/g)].map((m) => m[1]);
  assert.equal(hrefs.length, 2, 'Open challenge + unsubscribe');
  assert.match(hrefs[0], new RegExp(`/learn/challenges/${chId}$`));
  assert.match(hrefs[1], /\/email\/unsubscribe\?t=/);
  assert.match(msg.html, />Open challenge<\/a>/);
  assert.doesNotMatch(msg.html, /<img/i);
  assert.equal((msg.text.match(/https?:\/\//g) ?? []).length, 2, 'text part: the challenge link and unsubscribe only');
  assert.match(msg.unsubscribe_url, /\/email\/unsubscribe\?t=[0-9a-f]{64}$/);
  // everyone in the class got the in-app notification
  const notes = (await db.query(`select count(distinct user_id)::int n from public.notifications where type = 'daily_challenge' and data ->> 'challenge_id' = $1`, [chId])).rows[0].n;
  const students = (await db.query(`select count(*)::int n from public.class_enrolments where class_id = $1 and status = 'active'`, [CLASS])).rows[0].n;
  assert.equal(notes, students, 'every active student in the class');
  assert.ok(notes >= 2);
  denied(await student.rpc('email_overview'), 'admin only');
  const ov = ok(await admin.rpc('email_overview'));
  assert.equal(ov.opted_in, 2);
});

test('warm-up: the daily cap starts at 50 and doubles each week to the limit; editable; first send date recorded', async () => {
  const cap = async () => (await db.query(`select private.email_day_cap() c`)).rows[0].c;
  const from = (await db.query(`select private.config('email_warmup_from') v`)).rows[0].v;
  assert.ok(from, 'recorded when the worker reported the first email as sent');
  const setFrom = (daysAgo) => db.query(`update private.app_config set value = (private.accra_today() - $1::int)::text where key = 'email_warmup_from'`, [daysAgo]);
  await db.query(`update public.platform_settings set value = '{"enabled": true}' where key = 'limits.email'`);
  try {
    await setFrom(0); assert.equal(await cap(), 50);
    await setFrom(6); assert.equal(await cap(), 50);
    await setFrom(7); assert.equal(await cap(), 100);
    await setFrom(14); assert.equal(await cap(), 200);
    await setFrom(21); assert.equal(await cap(), 400);
    await setFrom(300); assert.equal(await cap(), 400);
    await db.query(`update public.platform_settings set value = '{"enabled": true, "start_day": 30, "step_days": 3, "platform_day": 100}' where key = 'limits.email'`);
    await setFrom(4); assert.equal(await cap(), 60);
    await db.query(`update public.platform_settings set value = '{"enabled": true, "start_day": 0}' where key = 'limits.email'`);
    assert.equal(await cap(), 400, '0 = no warm-up');
    await assert.rejects(db.query(`update public.platform_settings set value = '{"warmup": 5}' where key = 'limits.email'`), /Unknown setting/);
    const ov = ok(await admin.rpc('email_overview'));
    assert.equal(ov.full_cap, 400); assert.equal(ov.start_day, 0);
    denied(await student.schema('private').from('app_config').select('*'), 'private');
  } finally {
    await db.query(`update private.app_config set value = $1 where key = 'email_warmup_from'`, [from]);
    await db.query(`update public.platform_settings set value = '{}' where key = 'limits.email'`);
  }
});

test('confirmation email: plain subject, one Confirm button, unsubscribe, no images', async () => {
  const r = (await db.query(`insert into private.email_outbox (user_id, kind, token, status) values ($1, 'confirm', 'tok-tok-tok-tok-tok-tok-1', 'failed') returning *`, [STUDENT2])).rows[0];
  const msg = (await db.query(`select private.email_message(o) m from private.email_outbox o where o.id = $1`, [r.id])).rows[0].m;
  await db.query(`delete from private.email_outbox where id = $1`, [r.id]);
  assert.equal(msg.subject, 'Please confirm your daily challenge emails');
  const hrefs = [...msg.html.matchAll(/href="([^"]+)"/g)].map((m) => m[1]);
  assert.equal(hrefs.length, 2);
  assert.match(hrefs[0], /\/email\/confirm\?t=tok-tok-tok-tok-tok-tok-1$/);
  assert.match(msg.html, />Confirm emails<\/a>/);
  assert.match(msg.text, /^Hi \S+,\n\nYou asked ProfJero EduPro/);
  assert.doesNotMatch(msg.html, /<img/i);
});
