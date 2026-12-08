// 1.2 Summary notes (features.summary_notes): a student's notes are private to them (no teacher, admin or other
// learner can read them), capped in the database, limited to courses and lessons they can open, and survive the
// course being removed. Teachers write a lesson's Key points; students who can open the lesson read them.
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

const LEARNER = '00000000-0000-4000-a000-000000000003';
const TEACHER = '00000000-0000-4000-a000-000000000002';
// Own fixtures, so other test files' enrolments do not matter.
const PY = '00000000-0000-4000-cc00-000000000101'; const L2 = '00000000-0000-4000-cc00-000000000111'; const L1 = L2;
const SCHOOL_COURSE = '00000000-0000-4000-cc00-000000000201'; // a draft course: the learner cannot open it
const SCHOOL_LESSON = '00000000-0000-4000-cc00-000000000211';
const TMP = '00000000-0000-4000-cc00-000000000001'; const TMP_L = '00000000-0000-4000-cc00-000000000011';
let db, admin, teacher, learner, learner2;

before(async () => {
  db = new pg.Client({ connectionString: DB_URL }); await db.connect();
  for (const [c, l, slug, title, status] of [[PY, L2, 'notes-course', 'Python Foundations', 'published'], [SCHOOL_COURSE, SCHOOL_LESSON, 'notes-closed', 'Closed course', 'draft']]) {
    await db.query(`insert into public.courses (id, slug, title, visibility, enrolment_method, status, owner_id, published_at)
                    values ($1, $2, $3, 'public', 'open', $4, $5, now())`, [c, slug, title, status, TEACHER]);
    const m = c.replace(/01$/, '21');
    await db.query(`insert into public.course_modules (id, course_id, title) values ($1, $2, 'M')`, [m, c]);
    await db.query(`insert into public.lessons (id, course_id, module_id, title, status) values ($1, $2, $3, 'Variables and types', 'published')`, [l, c, m]);
  }
  await db.query(`insert into public.lesson_blocks (lesson_id, type, position, content) values ($1, 'paragraph', 0, '{"text":"x"}')`, [L2]);
  await db.query(`insert into public.course_enrolments (course_id, user_id) values ($1, $2) on conflict (course_id, user_id) do update set status = 'active'`, [PY, LEARNER]);
  await db.query(`insert into public.courses (id, slug, title, visibility, enrolment_method, status, owner_id, published_at)
                  values ($1, 'notes-tmp', 'Removable course', 'public', 'open', 'published', '00000000-0000-4000-a000-000000000002', now())`, [TMP]);
  await db.query(`insert into public.course_modules (id, course_id, title) values ($1, $2, 'M')`, ['00000000-0000-4000-cc00-000000000021', TMP]);
  await db.query(`insert into public.lessons (id, course_id, module_id, title, status) values ($1, $2, $3, 'Tmp lesson', 'published')`, [TMP_L, TMP, '00000000-0000-4000-cc00-000000000021']);
  await db.query(`insert into public.course_enrolments (course_id, user_id) values ($1, $2) on conflict (course_id, user_id) do update set status = 'active'`, [TMP, LEARNER]);
  [admin, teacher, learner, learner2] = await Promise.all(['owner@profjero.test', 'teacher@profjero.test', 'learner@profjero.test', 'learner2@profjero.test'].map(as));
});
after(async () => {
  await db.query(`update public.platform_settings set value = 'false' where key = 'features.summary_notes'`);
  await db.query(`update public.platform_settings set value = '{}' where key = 'limits.summary_notes'`);
  await db.end();
});
const setSwitch = async (on) => ok(await admin.from('platform_settings').update({ value: on }).eq('key', 'features.summary_notes'));
const note = (n) => learner.from('student_notes').insert(n).select('id, course_id, lesson_id, course_title, title').single();

test('switched off: nobody can write a note', async () => {
  denied(await note({ title: 'Hi', body: 'x' }), 'switch off');
});

test('a student writes notes on their own courses and lessons, or general notes', async () => {
  await setSwitch(true);
  const g = ok(await note({ title: '  General revision  ', body: 'Photosynthesis…' }));
  assert.equal(g.title, 'General revision'); assert.equal(g.course_id, null);
  const n = ok(await note({ lesson_id: L2, title: 'Variables', body: 'x = 1' }));
  assert.equal(n.course_id, PY, 'the course is filled in from the lesson');
  assert.equal(n.course_title, 'Python Foundations');
  denied(await note({ course_id: SCHOOL_COURSE, title: 'Not mine', body: '' }), 'a course the student cannot open');
  denied(await note({ course_id: PY, lesson_id: SCHOOL_LESSON, title: 'Wrong', body: '' }), 'a lesson from another course');
  denied(await learner2.from('student_notes').insert({ lesson_id: L2, title: 'Not enrolled', body: '' }), 'not enrolled');
  denied(await note({ title: '', body: 'no title' }), 'a title is needed');
  denied(await learner.from('student_notes').insert({ owner_id: '00000000-0000-4000-a000-000000000004', title: 'Spoof', body: '' }), 'cannot write as someone else');
});

test('only the writer can read or change a note — not another learner, the teacher or an admin', async () => {
  const mine = ok(await learner.from('student_notes').select('id, body'));
  assert.equal(mine.length, 2);
  for (const [who, c] of [['learner2', learner2], ['teacher', teacher], ['admin', admin], ['visitor', mk()]]) {
    const r = await c.from('student_notes').select('id');
    assert.equal((r.data ?? []).length, 0, `${who} cannot read`);
    await c.from('student_notes').update({ body: 'hacked' }).eq('id', mine[0].id);
    await c.from('student_notes').delete().eq('id', mine[0].id);
  }
  const { rows } = await db.query(`select body from public.student_notes where id = $1`, [mine[0].id]);
  assert.equal(rows.length, 1); assert.notEqual(rows[0].body, 'hacked');
});

test('the caps are enforced in the database and editable by the admin', async () => {
  ok(await admin.from('platform_settings').update({ value: { max_total_chars: 200, max_note_chars: 100 } }).eq('key', 'limits.summary_notes'));
  denied(await note({ title: 'Long', body: 'a'.repeat(101) }), 'one note over the per-note cap');
  const u = ok(await learner.rpc('my_notes_usage'));
  assert.equal(u.max_total, 200); assert.equal(u.max_note, 100);
  const a = ok(await note({ title: 'A', body: 'a'.repeat(100) }));
  const r = await note({ title: 'B', body: 'b'.repeat(100) });
  assert.match(r.error?.message ?? '', /You have used [\d,]+ of 200 characters/);
  ok(await learner.from('student_notes').update({ body: 'short' }).eq('id', a.id), 'shortening is always allowed');
  ok(await learner.from('student_notes').delete().eq('id', a.id));
  ok(await admin.from('platform_settings').update({ value: {} }).eq('key', 'limits.summary_notes'));
  const d = ok(await learner.rpc('my_notes_usage'));
  assert.deepEqual([d.max_total, d.max_note, d.enabled], [100000, 20000, true]);
});

test('notes survive their course being removed, keeping its name', async () => {
  const n = ok(await note({ lesson_id: TMP_L, title: 'Tmp', body: 'keep me' }));
  await db.query(`update public.platform_settings set value = 'true' where key = 'features.course_delete'`);
  ok(await admin.rpc('delete_course', { p_course: TMP, p_confirm_title: 'Removable course' }));
  ok(await admin.rpc('purge_course', { p_course: TMP }), 'deleting the course is not blocked by notes');
  await db.query(`update public.platform_settings set value = 'false' where key = 'features.course_delete'`);
  const [k] = ok(await learner.from('student_notes').select('course_id, lesson_id, course_title, body').eq('id', n.id));
  assert.deepEqual(k, { course_id: null, lesson_id: null, course_title: 'Removable course', body: 'keep me' });
  ok(await learner.from('student_notes').update({ body: 'still editable' }).eq('id', n.id));
});

test('Key points: the course teacher writes them (2,000 characters); students who can open the lesson read them', async () => {
  denied(await learner.from('lesson_key_points').insert({ lesson_id: L2, body: 'mine' }), 'a learner cannot write');
  denied(await teacher.from('lesson_key_points').insert({ lesson_id: L2, body: 'k'.repeat(2001) }), 'too long');
  ok(await teacher.from('lesson_key_points').insert({ lesson_id: L2, body: 'Variables store values.' }));
  const [r] = ok(await learner.from('lesson_key_points').select('body').eq('lesson_id', L2));
  assert.equal(r.body, 'Variables store values.');
  assert.equal(ok(await learner2.from('lesson_key_points').select('body').eq('lesson_id', L2)).length, 0, 'not enrolled');
  assert.equal(ok(await mk().from('lesson_key_points').select('body').eq('lesson_id', L2)).length, 0, 'visitor');
  const other = await as('schoolteacher@profjero.test');
  denied(await other.from('lesson_key_points').update({ body: 'x' }).eq('lesson_id', L2).select().single(), 'another teacher cannot change them');
  // One request returns the lesson's blocks and Key points together.
  const [l] = ok(await learner.from('lessons').select('id, lesson_key_points(body), lesson_blocks(type)').eq('id', L1));
  assert.ok(Array.isArray(l.lesson_blocks) && l.lesson_blocks.length > 0);
  await setSwitch(false);
  assert.equal(ok(await learner.from('lesson_key_points').select('body').eq('lesson_id', L2)).length, 0, 'hidden while switched off');
  assert.equal(ok(await teacher.from('lesson_key_points').select('body').eq('lesson_id', L2)).length, 1, 'the teacher still sees them');
});
