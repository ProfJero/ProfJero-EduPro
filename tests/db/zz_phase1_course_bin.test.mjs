// Course deletion (features.course_delete): only platform admins move a course to the bin by typing its name;
// it disappears for learners and teachers at once, can be restored, and is removed for good by "Delete now"
// or by the nightly cleanup after 30 days. Certificates survive.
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

const TEACHER = '00000000-0000-4000-a000-000000000002'; const LEARNER = '00000000-0000-4000-a000-000000000003';
const C = '00000000-0000-4000-cb00-000000000001'; const C2 = '00000000-0000-4000-cb00-000000000002'; const C3 = '00000000-0000-4000-cb00-000000000003';
const M = '00000000-0000-4000-cb00-000000000011'; const L = '00000000-0000-4000-cb00-000000000021';
const A = '00000000-0000-4000-cb00-000000000031';
const TITLE = 'Bin Test Course';
const CLASS = '00000000-0000-4000-c000-000000000010';
let db, admin, teacher, learner, classTeacher;

before(async () => {
  db = new pg.Client({ connectionString: DB_URL }); await db.connect();
  for (const [id, slug, title] of [[C, 'bin-test', TITLE], [C2, 'bin-test-2', 'Old bin course'], [C3, 'bin-test-3', 'Recent bin course']]) {
    await db.query(`insert into public.courses (id, slug, title, visibility, enrolment_method, status, owner_id, published_at)
                    values ($1, $2, $3, 'public', 'open', 'published', $4, now())`, [id, slug, title, TEACHER]);
  }
  await db.query(`insert into public.class_courses (class_id, course_id) values ($1, $2)`, [CLASS, C]);
  await db.query(`insert into public.course_modules (id, course_id, title) values ($1, $2, 'M')`, [M, C]);
  await db.query(`insert into public.lessons (id, course_id, module_id, title, status) values ($1, $2, $3, 'L', 'published')`, [L, C, M]);
  await db.query(`insert into public.course_enrolments (course_id, user_id) values ($1, $2)`, [C, LEARNER]);
  await db.query(`insert into public.assessments (id, title, course_id, status, created_by) values ($1, 'Bin quiz', $2, 'published', $3)`, [A, C, TEACHER]);
  await db.query(`insert into public.assessment_attempts (assessment_id, user_id, attempt_no, status, submitted_at) values ($1, $2, 1, 'submitted', now())`, [A, LEARNER]);
  await db.query(`insert into public.certificates (serial, user_id, course_id, learner_name, course_title, issuer_name, completed_on)
                  values ('BINTEST-0001', $1, $2, 'Ama Learner', $3, 'ProfJero', current_date)`, [LEARNER, C, TITLE]);
  [admin, teacher, learner, classTeacher] = await Promise.all(['owner@profjero.test', 'teacher@profjero.test', 'learner@profjero.test', 'schoolteacher@profjero.test'].map(as));
});
after(async () => {
  await db.query(`update public.platform_settings set value = 'false' where key = 'features.course_delete'`);
  await db.end();
});
const setSwitch = async (on) => ok(await admin.from('platform_settings').update({ value: on }).eq('key', 'features.course_delete'));
const seen = async (c, id) => (ok(await c.from('courses').select('id').eq('id', id))).length === 1;

test('switched off: even an admin cannot delete; the owner still cannot delete a published course', async () => {
  denied(await admin.rpc('delete_course', { p_course: C, p_confirm_title: TITLE }), 'switch off');
  await teacher.from('courses').delete().eq('id', C);
  assert.ok(await seen(admin, C), 'a published course is not deleted by its owner');
});

test('only a platform admin can see the impact, delete, restore, purge or list the bin', async () => {
  await setSwitch(true);
  for (const c of [teacher, learner]) {
    denied(await c.rpc('course_delete_impact', { p_course: C }));
    denied(await c.rpc('delete_course', { p_course: C, p_confirm_title: TITLE }));
    denied(await c.rpc('restore_course', { p_course: C }));
    denied(await c.rpc('purge_course', { p_course: C }));
    denied(await c.rpc('deleted_courses'));
  }
  const imp = ok(await admin.rpc('course_delete_impact', { p_course: C }));
  assert.deepEqual([imp.students, imp.lessons, imp.assessments, imp.attempts, imp.certificates, imp.classes], [2, 1, 1, 1, 1, 1], 'the class link enrols its student too');
  denied(await admin.rpc('purge_course', { p_course: C }), 'Delete now only works on a course in the bin');
});

test('the name must be typed; the course then disappears for the learner and the owner', async () => {
  denied(await admin.rpc('delete_course', { p_course: C, p_confirm_title: 'Bin Test' }), 'wrong name');
  assert.ok(await seen(learner, C) && await seen(teacher, C));
  ok(await admin.rpc('delete_course', { p_course: C, p_confirm_title: '  bin test course ' }));
  assert.equal(await seen(learner, C), false, 'learner');
  assert.equal(await seen(teacher, C), false, 'owner');
  assert.equal(await seen(mk(), C), false, 'visitor');
  const ctx = ok(await learner.rpc('my_context'));
  assert.equal(ctx.courses.some((e) => e.course_id === C), false, 'gone from the learner\'s start-up bundle');
  assert.equal(ok(await learner.from('assessments').select('id').eq('id', A)).length, 0, 'its quiz closes for the learner');
  denied(await learner.rpc('start_attempt', { p_assessment: A }), 'cannot start its quiz');
  assert.equal(ok(await classTeacher.rpc('class_learning', { p_class: CLASS })).some((r) => r.course_id === C), false, 'gone from the class page');
  assert.ok(await seen(admin, C), 'admin still sees it');
  await teacher.from('courses').update({ status: 'published' }).eq('id', C);
  assert.equal(ok(await teacher.from('lessons').select('id').eq('course_id', C)).length, 0, 'owner cannot read its lessons');
  const { rows: [r] } = await db.query(`select status, status_before_delete from public.courses where id = $1`, [C]);
  assert.deepEqual([r.status, r.status_before_delete], ['archived', 'published'], 'owner cannot bring it back');
  const bin = ok(await admin.rpc('deleted_courses'));
  assert.ok(bin.some((b) => b.id === C && b.prior_status === 'published'));
  denied(await admin.rpc('delete_course', { p_course: C, p_confirm_title: TITLE }), 'already in the bin');
});

test('restore puts it back as it was', async () => {
  ok(await admin.rpc('restore_course', { p_course: C }));
  assert.ok(await seen(learner, C) && await seen(teacher, C));
  assert.ok(ok(await learner.rpc('my_context')).courses.some((e) => e.course_id === C), 'back on the learner\'s list');
  assert.ok(ok(await classTeacher.rpc('class_learning', { p_class: CLASS })).some((r) => r.course_id === C), 'back on the class page');
  const { rows: [r] } = await db.query(`select status, deleted_at from public.courses where id = $1`, [C]);
  assert.deepEqual([r.status, r.deleted_at], ['published', null]);
});

test('Delete now removes the course and its records; the certificate survives', async () => {
  ok(await admin.rpc('delete_course', { p_course: C, p_confirm_title: TITLE }));
  ok(await admin.rpc('purge_course', { p_course: C }));
  const { rows: [n] } = await db.query(`select (select count(*) from public.courses where id = $1)::int c,
      (select count(*) from public.lessons where course_id = $1)::int l, (select count(*) from public.course_enrolments where course_id = $1)::int e,
      (select count(*) from public.assessments where id = $2)::int a`, [C, A]);
  assert.deepEqual(n, { c: 0, l: 0, e: 0, a: 0 });
  const cert = ok(await learner.from('certificates').select('course_id, course_title').eq('serial', 'BINTEST-0001'));
  assert.deepEqual(cert, [{ course_id: null, course_title: TITLE }], 'the learner keeps the certificate');
  const v = ok(await mk().rpc('verify_certificate', { p_serial: 'bintest-0001' }));
  assert.equal(v.course_title, TITLE); assert.equal(v.course_slug, null);
});

test('the nightly cleanup removes only courses in the bin for 30 days', async () => {
  ok(await admin.rpc('delete_course', { p_course: C2, p_confirm_title: 'Old bin course' }));
  ok(await admin.rpc('delete_course', { p_course: C3, p_confirm_title: 'Recent bin course' }));
  await db.query(`update public.courses set deleted_at = now() - interval '31 days' where id = $1`, [C2]);
  await db.query(`update public.courses set deleted_at = now() - interval '5 days' where id = $1`, [C3]);
  const { rows: [p] } = await db.query(`select private.purge_course_bin() n`);
  assert.equal(p.n, 1);
  const { rows } = await db.query(`select id from public.courses where id = any($1)`, [[C2, C3]]);
  assert.deepEqual(rows.map((r) => r.id), [C3]);
});
