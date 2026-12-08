// 1.6 Teacher tools (features.teacher_tools): import_questions adds a CSV's questions to a bank in one
// request, all or nothing, with every row checked on the server and the error naming the spreadsheet row;
// at most limits.question_import.max_rows rows. duplicate_assessment copies an assessment (settings and
// question list) to a course or class the caller can manage, including the same class; the copy is a
// draft with no dates and no attempts. Learners and other teachers are refused; off means teachers are
// refused while platform admins can preview.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createClient } from '@supabase/supabase-js';
import pg from 'pg';

const URL = process.env.SUPABASE_URL ?? 'http://127.0.0.1:54321';
const ANON = process.env.SUPABASE_ANON_KEY;
const DB_URL = process.env.DB_URL ?? 'postgresql://postgres:postgres@127.0.0.1:54322/postgres';
const mk = () => createClient(URL, ANON, { auth: { persistSession: false, autoRefreshToken: false } });
async function as(email) { const c = mk(); const { error } = await c.auth.signInWithPassword({ email, password: 'DevPassw0rd!' }); if (error) throw error; return c; }
const ok = (r) => { assert.ifError(r.error); return r.data; };

const CLASS = '00000000-0000-4000-c000-000000000010'; const OTHER_SCHOOL_CLASS = '00000000-0000-4000-c000-000000000020';
const CLASS_TEACHER = '00000000-0000-4000-a000-000000000006'; const COURSE = '00000000-0000-4000-d000-000000000001';
const KOFI = '00000000-0000-4000-a000-000000000007';
const BANK = '00000000-0000-4000-e160-000000000001'; const QUIZ = '00000000-0000-4000-e160-000000000002';
const Q1 = '00000000-0000-4000-e160-000000000011'; const Q2 = '00000000-0000-4000-e160-000000000012';
let db, teacher, classTeacher, learner, owner;

const ROWS = [
  { row: 2, type: 'multiple_choice', prompt: 'Which part carries out instructions?', options: [{ label: 'Monitor' }, { label: 'CPU' }, { label: 'Keyboard' }], key: { correct_index: [1] }, marks: 1, difficulty: 'easy', tags: ['cpu'] },
  { row: 3, type: 'multiple_select', prompt: 'Input devices?', options: [{ label: 'Mouse' }, { label: 'Speaker' }, { label: 'Scanner' }], key: { correct_index: [0, 2] }, marks: 2 },
  { row: 4, type: 'true_false', prompt: 'RAM keeps data with the power off.', options: [{ label: 'True' }, { label: 'False' }], key: { correct_index: [1] } },
  { row: 5, type: 'fill_blank', prompt: '1 byte = ___ bits', key: { accepted: ['8', 'eight'], case_sensitive: false } },
  { row: 6, type: 'short_answer', prompt: 'Name system software, e.g. “Windows”.', key: { accepted: [], case_sensitive: false }, explanation: 'Costs £0 – café “quotes”' },
  { row: 7, type: 'essay', prompt: 'Explain networks, with commas, quotes "and" more.', key: {}, marks: 5, difficulty: 'hard' },
  { row: 8, type: 'matching', prompt: 'Match units', data: { left: [{ id: 'l1', text: 'KB' }, { id: 'l2', text: 'MB' }], right: [{ id: 'r1', text: '1,024 B' }, { id: 'r2', text: '1,024 KB' }] }, key: { pairs: { l1: 'r1', l2: 'r2' } } },
  { row: 9, type: 'ordering', prompt: 'Machine cycle', data: { items: [{ id: 'a', text: 'Fetch' }, { id: 'b', text: 'Decode' }, { id: 'c', text: 'Execute' }] }, key: { order: ['a', 'b', 'c'] } },
];
const count = async () => Number((await db.query('select count(*) n from public.questions where bank_id = $1', [BANK])).rows[0].n);
const setSwitch = (on) => db.query(`update public.platform_settings set value = $1::jsonb where key = 'features.teacher_tools'`, [on ? 'true' : 'false']);

before(async () => {
  db = new pg.Client({ connectionString: DB_URL }); await db.connect();
  await db.query(`insert into public.question_banks (id, title, owner_id) values ($1, 'Import bank', $2)`, [BANK, CLASS_TEACHER]);
  await db.query(`insert into public.questions (id, bank_id, type, prompt, marks) values ($2, $1, 'essay', 'Q one', 2), ($3, $1, 'essay', 'Q two', 3)`, [BANK, Q1, Q2]);
  await db.query(`insert into public.assessments (id, title, instructions, class_id, status, max_attempts, opens_at, closes_at, duration_minutes, pass_mark_pct, results_visibility, created_by, integrity, results_released)
                  values ($1, 'Term test', 'Answer all.', $2, 'published', 2, now() - interval '1 day', now() + interval '1 day', 30, 60, 'manual', $3, '{"block_copy": true}', true)`, [QUIZ, CLASS, CLASS_TEACHER]);
  await db.query(`insert into public.assessment_questions (assessment_id, question_id, position, marks_override) values ($1, $2, 1, 4), ($1, $3, 0, null)`, [QUIZ, Q1, Q2]);
  await db.query(`insert into public.assessment_attempts (assessment_id, user_id, attempt_no, status, submitted_at) values ($1, $2, 1, 'submitted', now())`, [QUIZ, KOFI]);
  await setSwitch(true);
  [teacher, classTeacher, learner, owner] = await Promise.all(['teacher@profjero.test', 'schoolteacher@profjero.test', 'student@profjero.test', 'owner@profjero.test'].map(as));
});
after(async () => {
  await setSwitch(false);
  await db.query(`update public.platform_settings set value = '{}'::jsonb where key = 'limits.question_import'`);
  await db.end();
});

test('import: every type goes in, in one request, with symbols and quotes kept', async () => {
  const n = ok(await classTeacher.rpc('import_questions', { p_bank: BANK, p_rows: ROWS }));
  assert.equal(n, 8);
  assert.equal(await count(), 10);
  const mc = (await db.query(`select q.id, k.answer, (select array_agg(o.label order by o.position) from public.question_options o where o.question_id = q.id) labels
                              from public.questions q join public.question_answer_keys k on k.question_id = q.id where q.bank_id = $1 and q.prompt like 'Which part%'`, [BANK])).rows[0];
  assert.deepEqual(mc.labels, ['Monitor', 'CPU', 'Keyboard']);
  const cpu = (await db.query(`select id from public.question_options where question_id = $1 and label = 'CPU'`, [mc.id])).rows[0].id;
  assert.deepEqual(mc.answer, { correct: [cpu] }, 'the correct option is the CPU');
  const sa = (await db.query(`select explanation from public.questions where bank_id = $1 and type = 'short_answer'`, [BANK])).rows[0];
  assert.equal(sa.explanation, 'Costs £0 – café “quotes”');
  assert.equal(ok(await learner.from('question_answer_keys').select('question_id').eq('question_id', mc.id)).length, 0, 'a learner cannot read the answer keys');
});

test('import: one bad row adds nothing, and the error names the row', async () => {
  const before = await count();
  const bad = [...ROWS.slice(0, 3), { row: 14, type: 'multiple_choice', prompt: 'Q', options: [{ label: 'a' }, { label: 'b' }], key: { correct_index: [4] } }];
  const r = await classTeacher.rpc('import_questions', { p_bank: BANK, p_rows: bad });
  assert.ok(r.error); assert.match(r.error.message, /Row 14: the correct answer is not one of the options/);
  assert.equal(await count(), before, 'nothing was added');
  for (const [row, msg] of [[{ row: 3, type: 'poem', prompt: 'x' }, /Row 3: unknown question type/], [{ row: 5, type: 'essay', prompt: '  ' }, /Row 5: the question is empty/],
    [{ row: 6, type: 'fill_blank', prompt: 'x', key: { accepted: [] } }, /Row 6: add at least one accepted answer/], [{ row: 7, type: 'essay', prompt: 'x', marks: 0 }, /Row 7: marks must be more than 0/],
    [{ row: 8, type: 'multiple_choice', prompt: 'x', options: [{ label: 'a' }, { label: 'b' }], key: { correct_index: [0, 1] } }, /Row 8: only one option/]]) {
    const e = (await classTeacher.rpc('import_questions', { p_bank: BANK, p_rows: [row] })).error;
    assert.ok(e && msg.test(e.message), `${JSON.stringify(row)} → ${e?.message}`);
  }
  assert.equal(await count(), before);
});

test('import: the row limit, the switch, and who may import', async () => {
  await db.query(`update public.platform_settings set value = '{"max_rows": 2}'::jsonb where key = 'limits.question_import'`);
  const r = await classTeacher.rpc('import_questions', { p_bank: BANK, p_rows: ROWS.slice(0, 3) });
  assert.ok(r.error); assert.match(r.error.message, /At most 2 questions per import/);
  await db.query(`update public.platform_settings set value = '{}'::jsonb where key = 'limits.question_import'`);
  assert.ok((await teacher.rpc('import_questions', { p_bank: BANK, p_rows: ROWS.slice(0, 1) })).error, 'another teacher cannot import into this bank');
  assert.ok((await learner.rpc('import_questions', { p_bank: BANK, p_rows: ROWS.slice(0, 1) })).error, 'a learner cannot import');
  await setSwitch(false);
  const off = await classTeacher.rpc('import_questions', { p_bank: BANK, p_rows: ROWS.slice(0, 1) });
  assert.ok(off.error); assert.match(off.error.message, /not switched on/);
  assert.equal(ok(await owner.rpc('import_questions', { p_bank: BANK, p_rows: ROWS.slice(0, 1) })), 1, 'a platform admin can preview it');
  await setSwitch(true);
});

test('duplicate: same class (resit) — a dated, published quiz becomes a draft with no dates and no attempts', async () => {
  const id = ok(await classTeacher.rpc('duplicate_assessment', { p_assessment: QUIZ, p_class: CLASS }));
  const c = (await db.query('select * from public.assessments where id = $1', [id])).rows[0];
  assert.equal(c.title, 'Term test (copy)'); assert.equal(c.class_id, CLASS); assert.equal(c.status, 'draft');
  assert.equal(c.opens_at, null); assert.equal(c.closes_at, null); assert.equal(c.results_released, false);
  assert.equal(c.created_by, CLASS_TEACHER);
  assert.equal(c.instructions, 'Answer all.'); assert.equal(c.max_attempts, 2); assert.equal(c.duration_minutes, 30); assert.equal(Number(c.pass_mark_pct), 60);
  assert.equal(c.results_visibility, 'manual'); assert.deepEqual(c.integrity, { block_copy: true });
  const qs = (await db.query('select question_id, position, marks_override from public.assessment_questions where assessment_id = $1 order by position', [id])).rows;
  assert.deepEqual(qs.map((q) => [q.question_id, q.position, q.marks_override && Number(q.marks_override)]), [[Q2, 0, null], [Q1, 1, 4]], 'same questions, order and marks');
  assert.equal(Number((await db.query('select count(*) n from public.assessment_attempts where assessment_id = $1', [id])).rows[0].n), 0);
  const named = ok(await classTeacher.rpc('duplicate_assessment', { p_assessment: QUIZ, p_class: CLASS, p_title: 'Term test — resit' }));
  assert.equal((await db.query('select title from public.assessments where id = $1', [named])).rows[0].title, 'Term test — resit');
  assert.ok(ok(await learner.from('assessments').select('id').eq('id', id)).length === 0, 'learners do not see the draft copy');
});

test('duplicate: only to places the caller may manage; learners and other teachers are refused', async () => {
  assert.ok((await classTeacher.rpc('duplicate_assessment', { p_assessment: QUIZ, p_class: OTHER_SCHOOL_CLASS })).error, 'not to another school\'s class');
  assert.ok((await classTeacher.rpc('duplicate_assessment', { p_assessment: QUIZ, p_course: COURSE })).error, 'not to another teacher\'s course');
  assert.ok((await classTeacher.rpc('duplicate_assessment', { p_assessment: QUIZ })).error, 'a target is required');
  assert.ok((await classTeacher.rpc('duplicate_assessment', { p_assessment: QUIZ, p_class: CLASS, p_course: COURSE })).error, 'only one target');
  assert.ok((await teacher.rpc('duplicate_assessment', { p_assessment: QUIZ, p_course: COURSE })).error, 'another teacher cannot copy this quiz, even to their own course');
  assert.ok((await learner.rpc('duplicate_assessment', { p_assessment: QUIZ, p_class: CLASS })).error, 'a learner is refused');
  await setSwitch(false);
  assert.ok((await classTeacher.rpc('duplicate_assessment', { p_assessment: QUIZ, p_class: CLASS })).error, 'switched off: teachers are refused');
  assert.ok(ok(await owner.rpc('duplicate_assessment', { p_assessment: QUIZ, p_class: CLASS })), 'a platform admin can preview it');
  await setSwitch(true);
});
