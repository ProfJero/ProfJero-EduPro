// Phase 0 (stabilise) + usage limits. Runs last (zz_) because it changes platform limits.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createClient } from '@supabase/supabase-js';

const URL = process.env.SUPABASE_URL ?? 'http://127.0.0.1:54321';
const ANON = process.env.SUPABASE_ANON_KEY;
const PASSWORD = 'DevPassw0rd!';
const mk = () => createClient(URL, ANON, { auth: { persistSession: false, autoRefreshToken: false } });
async function as(email) {
  const c = mk();
  const { error } = await c.auth.signInWithPassword({ email, password: PASSWORD });
  if (error) throw new Error(`${email}: ${error.message}`);
  return c;
}
const uid = async (c) => (await c.auth.getUser()).data.user.id;
const denied = (r, m) => assert.ok(r.error, m ?? 'expected error');
const PYTHON = '00000000-0000-4000-d000-000000000001';
const QUIZ = '00000000-0000-4000-e300-000000000001';
const SCHOOL_CLASS = '00000000-0000-4000-c000-000000000010'; // SHS 2 Science: schoolteacher teaches, student enrolled
let owner, learner, learner2, student, schoolteacher, anon;
const setLimit = (key, value) => owner.from('platform_settings').upsert({ key: `limits.${key}`, value, is_public: true });

before(async () => {
  owner = await as('owner@profjero.test');
  learner = await as('learner@profjero.test');
  learner2 = await as('learner2@profjero.test');
  student = await as('student@profjero.test');
  schoolteacher = await as('schoolteacher@profjero.test');
  anon = mk();
});
after(async () => {
  for (const k of ['messages', 'ai', 'uploads', 'error_reports', 'discussions']) await setLimit(k, {});
});

test('boot bundle: my_context carries my profile, settings, unread count, courses and classes only', async () => {
  const me = await uid(student);
  const ctx = (await student.rpc('my_context')).data;
  assert.equal(ctx.profile.id, me);
  assert.equal(typeof ctx.unread, 'number');
  assert.ok(ctx.settings['brand.name'], 'public settings included');
  assert.equal(ctx.settings['courses.school_teachers_can_publish'], undefined, 'private settings excluded');
  assert.ok(ctx.classes.some((c) => c.class_id === SCHOOL_CLASS));
  assert.ok(Array.isArray(ctx.courses));
  denied(await anon.rpc('my_context'), 'anonymous callers get nothing');
});

test('learner_work only returns my own submissions, grades and results', async () => {
  const w = (await learner.rpc('learner_work')).data;
  assert.ok(Array.isArray(w.assignments) && Array.isArray(w.assessments) && Array.isArray(w.activity));
  const other = (await learner2.rpc('learner_work')).data;
  const mine = new Set(w.assessments.flatMap((a) => a.attempts.map((t) => t.id)));
  assert.ok(!other.assessments.some((a) => a.attempts.some((t) => mine.has(t.id))), 'no attempts leak between learners');
});

test('save_answers saves a batch and only for the owner of the attempt', async () => {
  assert.ifError((await learner2.rpc('enrol_in_course', { p_course: PYTHON })).error);
  const start = await learner2.rpc('start_attempt', { p_assessment: QUIZ });
  assert.ifError(start.error);
  const payload = (await learner2.rpc('get_attempt', { p_attempt: start.data })).data;
  const [q1, q2] = payload.questions;
  const answers = { [q1.id]: { text: 'def' }, [q2.id]: { text: 'print' } };
  assert.ifError((await learner2.rpc('save_answers', { p_attempt: start.data, p_answers: answers })).error);
  const again = (await learner2.rpc('get_attempt', { p_attempt: start.data })).data;
  assert.deepEqual(again.questions.find((q) => q.id === q1.id).response, { text: 'def' });
  denied(await learner.rpc('save_answers', { p_attempt: start.data, p_answers: answers }), 'another learner cannot write into my attempt');
  denied(await learner2.rpc('save_answers', { p_attempt: start.data, p_answers: { 'not-a-question': {} } }), 'bad keys rejected');
});

test('usage limits: only admins change them, values are validated, and they are enforced', async () => {
  denied(await learner.from('platform_settings').upsert({ key: 'limits.messages', value: { per_user_day: 9999 }, is_public: true }).select().single(), 'learners cannot change limits');
  denied(await setLimit('messages', { per_user_day: -1 }).select().single(), 'negative numbers rejected');
  denied(await setLimit('messages', { surprise: 1 }).select().single(), 'unknown settings rejected');
  const used = (await student.from('usage_counters').select('count').eq('metric', 'messages')).data.reduce((n, r) => n + r.count, 0);
  assert.ifError((await setLimit('messages', { per_user_day: used + 2 })).error);

  const room = { room_type: 'class', room_id: SCHOOL_CLASS, user_id: await uid(student) };
  assert.ifError((await student.from('classroom_messages').insert({ ...room, body: 'one' })).error);
  assert.ifError((await student.from('classroom_messages').insert({ ...room, body: 'two' })).error);
  const third = await student.from('classroom_messages').insert({ ...room, body: 'three' });
  denied(third, 'third message today is blocked');
  assert.match(third.error.message, /most messages allowed today/);
  void used;
  const t = { room_type: 'class', room_id: SCHOOL_CLASS, user_id: await uid(schoolteacher) };
  for (const body of ['a', 'b', 'c']) assert.ifError((await schoolteacher.from('classroom_messages').insert({ ...t, body })).error, 'teachers are not capped');

  assert.ifError((await setLimit('messages', { enabled: false })).error);
  denied(await student.from('classroom_messages').insert({ ...room, body: 'off' }), 'chat switched off for learners');
  assert.ifError((await schoolteacher.from('classroom_messages').insert({ ...t, body: 'still here' })).error, 'teacher can still post');

  assert.ifError((await setLimit('ai', { enabled: false })).error);
  const ai = (await learner.rpc('ai_consume', { p_tokens: 0 })).data;
  assert.equal(ai.allowed, false);
  assert.match(ai.reason, /switched off/);

  assert.ifError((await setLimit('uploads', { enabled: false })).error);
  const up = (await learner.rpc('consume_quota', { p_feature: 'uploads' })).data;
  assert.equal(up.allowed, false);
  assert.ifError((await setLimit('uploads', { per_user_day: 1 })).error);
  assert.equal((await learner.rpc('consume_quota', { p_feature: 'uploads' })).data.allowed, true);
  assert.equal((await learner.rpc('consume_quota', { p_feature: 'uploads' })).data.allowed, false, 'daily upload cap');
  denied(await learner.rpc('consume_quota', { p_feature: 'anything' }));

  const usage = await owner.rpc('usage_overview');
  assert.ifError(usage.error);
  assert.ok(usage.data.metrics.messages.today >= 2);
  denied(await learner.rpc('usage_overview'), 'learners cannot see usage');
  assert.equal((await student.from('usage_counters').select('user_id').neq('user_id', await uid(student))).data.length, 0, 'learners see only their own counters');
});

test('client errors: anyone can report, each device is capped, only admins read them', async () => {
  assert.ifError((await setLimit('error_reports', { per_device_hour: 3 })).error);
  const device = `test-device-${Date.now()}`;
  for (let i = 0; i < 5; i++) {
    assert.ifError((await anon.rpc('report_client_error', { p_message: `TypeError: boom ${i}`, p_stack: 'x'.repeat(5000), p_path: '/learn', p_release: 'test', p_device: device,
      p_user_agent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 15_7 like Mac OS X)' })).error);
  }
  const rows = (await owner.from('client_errors').select('stack, os_name, os_version').eq('device_id', device)).data;
  assert.equal(rows.length, 3, 'capped per device per hour');
  assert.equal(rows[0].os_name, 'iOS');
  assert.equal(rows[0].os_version, '15.7');
  assert.ok(rows[0].stack.length <= 1000, 'stack trimmed to 1,000 characters');
  assert.equal((await learner.from('client_errors').select('id')).data.length, 0, 'learners cannot read reports');
  const h = await owner.rpc('client_health', { p_days: 1 });
  assert.ifError(h.error);
  assert.ok(h.data.platforms.some((p) => p.os === 'iOS' && p.version === '15'));
  denied(await learner.rpc('client_health', { p_days: 1 }));
});

test('groups: teacher can turn off self-join and cap group size', async () => {
  const tutor = learner2;
  const me = await uid(tutor);
  const cls = await tutor.from('school_classes').insert({ name: 'Phase 0 class', owner_id: me }).select('id, join_code').single();
  assert.ifError(cls.error);
  assert.ifError((await student.rpc('join_class_by_code', { p_code: cls.data.join_code })).error);
  const g = await tutor.from('study_groups').insert({ class_id: cls.data.id, name: 'Team A', created_by: me, max_members: 30 }).select('id').single();
  assert.ifError(g.error);
  assert.ifError((await tutor.from('school_classes').update({ groups_self_join: false, group_max_size: 4 }).eq('id', cls.data.id)).error);
  const join = await student.rpc('join_study_group', { p_group: g.data.id });
  denied(join, 'self-join off');
  assert.match(join.error.message, /places learners in groups/);
  denied(await student.from('study_groups').insert({ class_id: cls.data.id, name: 'My own', created_by: await uid(student) }).select().single(), 'learners cannot start groups');
  assert.ifError((await tutor.rpc('assign_group_member', { p_group: g.data.id, p_user: await uid(student) })).error, 'teacher places learners');
  assert.ifError((await tutor.from('school_classes').update({ groups_self_join: true }).eq('id', cls.data.id)).error);
  const own = await student.from('study_groups').insert({ class_id: cls.data.id, name: 'Capped', created_by: await uid(student), max_members: 50 }).select('max_members').single();
  denied(own, 'already in a group in this class (one group per class)');
});
