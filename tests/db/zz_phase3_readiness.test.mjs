// 3.4 Curriculum readiness (features.readiness).
// - Tags: only approved sub-strands, at most 3 per question or lesson, only by teachers who can edit the bank or
//   course, and only while the switch is on.
// - Readiness counts each student's latest answer per tagged question: quizzes once closed for everyone and
//   released (not "not counted"), daily challenges once closed, and Revise answers only 2 or more days after the
//   student last saw that question's answer.
// - A learner sees only their own readiness; the class view is for the class teacher and admins.
// - The CSV import takes sub-strand codes and tags the new questions.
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

const CLASS = '00000000-0000-4000-c000-000000000010'; // schoolteacher@ teaches, student@ enrolled
const TEACHER = '00000000-0000-4000-a000-000000000006';
const STUDENT = '00000000-0000-4000-a000-000000000007';
const COURSE = '00000000-0000-4000-d000-000000000002'; // owned by schoolteacher@
const BANK = '00000000-0000-4000-e000-0000000034b0';
const Q = (i) => `00000000-0000-4000-e100-0000000034${String(i).padStart(2, '0')}`;
const O = (i, j) => `00000000-0000-4000-e200-00000034${String(i).padStart(2, '0')}${j}0`;
const A = (i) => `00000000-0000-4000-e300-0000000034${String(i).padStart(2, '0')}`;
const T = (i) => `00000000-0000-4000-e500-0000000034${String(i).padStart(2, '0')}`;
const CH = '00000000-0000-4000-e400-000000003401';
let db, admin, teacher, otherTeacher, student, otherStudent, anon;
let S1, S2, OTHER, STRAND, STRAND_CODE, STRAND_ITEM, LESSON;

const set = (k, v) => db.query(`update public.platform_settings set value = $2::jsonb where key = $1`, [k, JSON.stringify(v)]);
const mine = async (c = student) => ok(await c.rpc('my_readiness'));
const strandOf = (r) => r.strands.find((s) => s.id === STRAND);

before(async () => {
  db = new pg.Client({ connectionString: DB_URL }); await db.connect();
  // Two sub-strands in one strand, one in another.
  const r = (await db.query(`
    select st.id strand, st.code strand_code,
           (select array_agg(ss.id order by ss.code) from public.curriculum_items ss where ss.parent_id = st.id and ss.kind = 'sub_strand') subs,
           (select ss.id from public.curriculum_items ss join public.curriculum_items s2 on s2.id = ss.parent_id
             where ss.kind = 'sub_strand' and s2.kind = 'strand' and s2.id <> st.id and s2.code like 'mathematics%' order by ss.code limit 1) other
      from public.curriculum_items st where st.kind = 'strand' and st.code = 'mathematics 1.1'`)).rows[0];
  [S1, S2] = r.subs; OTHER = r.other; STRAND = r.strand; STRAND_CODE = r.strand_code; STRAND_ITEM = r.strand;
  LESSON = (await db.query(`select id from public.lessons where course_id = $1 order by position limit 1`, [COURSE])).rows[0].id;
  await db.query(`insert into public.question_banks (id, title, owner_id) values ($1, 'Readiness bank', $2)`, [BANK, TEACHER]);
  for (let i = 1; i <= 7; i++) {
    await db.query(`insert into public.questions (id, bank_id, type, prompt, explanation) values ($1, $2, 'multiple_choice', $3, 'Because.')`, [Q(i), BANK, `Readiness question ${i}?`]);
    await db.query(`insert into public.question_options (id, question_id, label, position) values ($1, $3, 'Right', 0), ($2, $3, 'Wrong', 1)`, [O(i, 1), O(i, 2), Q(i)]);
    await db.query(`insert into public.question_answer_keys (question_id, answer) values ($1, $2)`, [Q(i), { correct: [O(i, 1)] }]);
  }
  [admin, teacher, otherTeacher, student, otherStudent] = await Promise.all(
    ['owner@profjero.test', 'schoolteacher@profjero.test', 'teacher@profjero.test', 'student@profjero.test', 'otherstudent@profjero.test'].map(as));
  anon = mk();
});
after(async () => {
  await set('features.readiness', false); await set('features.revision', false); await set('features.teacher_tools', false);
  await db.query(`delete from public.daily_challenges where id = $1`, [CH]);
  await db.query(`delete from public.assessments where id = any($1)`, [[A(1), A(2), A(3)]]);
  await db.query(`delete from public.questions where bank_id = $1`, [BANK]);
  await db.query(`delete from public.question_banks where id = $1`, [BANK]);
  await db.query(`delete from public.lesson_curriculum_links where lesson_id = $1`, [LESSON]);
  await db.end();
});

test('the switch exists and is off; nothing can be tagged or read while it is off', async () => {
  assert.equal((await db.query(`select value from public.platform_settings where key = 'features.readiness'`)).rows[0].value, false);
  denied(await teacher.rpc('tag_curriculum', { p_kind: 'question', p_ids: [Q(1)], p_item: S1 }));
  denied(await student.rpc('my_readiness'));
  denied(await teacher.rpc('class_readiness', { p_class: CLASS }));
});

test('tags: the bank owner tags sub-strands (at most 3); other teachers, learners and visitors cannot', async () => {
  await set('features.readiness', true);
  const r = ok(await teacher.rpc('tag_curriculum', { p_kind: 'question', p_ids: [Q(1), Q(2), Q(3), Q(4), Q(5)], p_item: S1 }));
  assert.deepEqual(r, { added: 5, already: 0, full: 0 });
  assert.equal(ok(await teacher.rpc('tag_curriculum', { p_kind: 'question', p_ids: [Q(1)], p_item: S1 })).already, 1);
  ok(await teacher.rpc('tag_curriculum', { p_kind: 'question', p_ids: [Q(6)], p_item: S2 }));
  ok(await teacher.rpc('tag_curriculum', { p_kind: 'question', p_ids: [Q(7)], p_item: OTHER }));
  // A strand is not a sub-strand.
  denied(await teacher.rpc('tag_curriculum', { p_kind: 'question', p_ids: [Q(2)], p_item: STRAND_ITEM }), 'only sub-strands');
  // At most 3 on a question.
  const subs = (await db.query(`select id from public.curriculum_items where kind = 'sub_strand' and code like 'mathematics 2.%' order by code limit 3`)).rows.map((x) => x.id);
  for (const s of subs.slice(0, 2)) ok(await teacher.rpc('tag_curriculum', { p_kind: 'question', p_ids: [Q(5)], p_item: s }));
  assert.equal(ok(await teacher.rpc('tag_curriculum', { p_kind: 'question', p_ids: [Q(5)], p_item: subs[2] })).full, 1);
  const direct = await teacher.from('question_curriculum_links').insert({ question_id: Q(5), item_id: subs[2] });
  denied(direct, 'the 4th tag is refused even when inserted directly');
  for (const s of subs.slice(0, 2)) ok(await teacher.rpc('untag_curriculum', { p_kind: 'question', p_id: Q(5), p_item: s }));
  // Others.
  denied(await otherTeacher.rpc('tag_curriculum', { p_kind: 'question', p_ids: [Q(1)], p_item: S2 }), 'another teacher');
  denied(await student.rpc('tag_curriculum', { p_kind: 'question', p_ids: [Q(1)], p_item: S2 }), 'a learner');
  denied(await anon.rpc('tag_curriculum', { p_kind: 'question', p_ids: [Q(1)], p_item: S2 }), 'a visitor');
  denied(await otherTeacher.rpc('untag_curriculum', { p_kind: 'question', p_id: Q(1), p_item: S1 }));
  assert.equal(ok(await otherTeacher.from('question_curriculum_links').select('item_id').eq('question_id', Q(1))).length, 0, 'other teachers cannot read the tags');
  assert.equal(ok(await student.from('question_curriculum_links').select('item_id').eq('question_id', Q(1))).length, 0, 'learners cannot read the tags');
  assert.equal(ok(await teacher.from('question_curriculum_links').select('item_id').eq('question_id', Q(1))).length, 1);
  // Lessons: the course's teacher only.
  ok(await teacher.rpc('tag_curriculum', { p_kind: 'lesson', p_ids: [LESSON], p_item: S1 }));
  denied(await otherTeacher.rpc('tag_curriculum', { p_kind: 'lesson', p_ids: [LESSON], p_item: S2 }));
  denied(await student.rpc('tag_curriculum', { p_kind: 'lesson', p_ids: [LESSON], p_item: S2 }));
  // Codes for the picker and the download.
  const codes = ok(await teacher.rpc('curriculum_codes', { p_subject: (await db.query(`select parent_id from public.curriculum_items where id = $1`, [STRAND])).rows[0].parent_id }));
  assert.ok(codes.some((c) => c.sub_strand_id === S1 && c.strand_code === STRAND_CODE));
  denied(await anon.rpc('curriculum_codes', { p_subject: STRAND }), 'visitors cannot list codes');
});

// Attempt by the student on an assessment: answers is { qIndex: correct? }.
async function attempt(aid, tid, answers, { closed = true, notCounted = false } = {}) {
  await db.query(`insert into public.assessments (id, title, kind, class_id, status, max_attempts, results_visibility, closes_at, created_by)
                  values ($1, 'Readiness quiz', 'quiz', $2, 'published', 3, 'after_close', $3, $4) on conflict (id) do nothing`,
    [aid, CLASS, closed ? new Date(Date.now() - 3600e3) : new Date(Date.now() + 86400e3), TEACHER]);
  for (const i of Object.keys(answers)) await db.query(`insert into public.assessment_questions (assessment_id, question_id, position) values ($1, $2, $3) on conflict do nothing`, [aid, Q(i), Number(i)]);
  await db.query(`insert into public.assessment_attempts (id, assessment_id, user_id, attempt_no, status, started_at, submitted_at, not_counted)
                  values ($1, $2, $3, 1, 'graded', now() - interval '2 hours', now() - interval '90 minutes', $4)`, [tid, aid, STUDENT, notCounted]);
  for (const [i, right] of Object.entries(answers)) {
    await db.query(`insert into public.attempt_answers (attempt_id, question_id, response, is_correct) values ($1, $2, $3, $4)`, [tid, Q(i), { option_id: right ? O(i, 1) : O(i, 2) }, right]);
  }
}

test('readiness counts closed, released quizzes only, never one still open or "not counted"', async () => {
  assert.equal(strandOf(await mine()), undefined, 'nothing yet');
  await attempt(A(1), T(1), { 1: true, 2: true, 3: true, 4: false, 5: false, 6: true }); // closed: 4 of 6 in the strand
  await attempt(A(2), T(2), { 1: false, 2: false, 3: false }, { closed: false }); // still open: must not count
  await attempt(A(3), T(3), { 4: true, 5: true }, { notCounted: true }); // not counted
  const s = strandOf(await mine());
  assert.equal(s.answered, 6); assert.equal(s.correct, 4);
  const subs = Object.fromEntries(s.sub_strands.map((x) => [x.id, x]));
  assert.equal(subs[S1].answered, 5); assert.equal(subs[S1].correct, 3);
  assert.equal(subs[S2].answered, 1); assert.equal(subs[S2].correct, 1);
  assert.ok(s.lessons.length <= 5);
  // Another learner sees nothing of this student's answers.
  assert.equal(strandOf(await mine(otherStudent)), undefined);
  denied(await anon.rpc('my_readiness'));
});

test('the latest answer counts: a closed daily challenge answered later replaces the quiz answer', async () => {
  await db.query(`insert into public.daily_challenges (id, class_id, title, day, opens_at, closes_at, question_ids, created_by)
                  values ($1, $2, 'Readiness challenge', current_date - 1, now() - interval '20 hours', now() - interval '10 minutes', $3, $4)`,
    [CH, CLASS, [Q(1), Q(2), Q(3), Q(4), Q(5)], TEACHER]);
  // Q1–Q4 now wrong, Q5 now right; submitted after the quiz (90 minutes ago).
  await db.query(`insert into public.daily_challenge_attempts (challenge_id, user_id, started_at, submitted_at, answers)
                  values ($1, $2, now() - interval '40 minutes', now() - interval '30 minutes', $3)`,
    [CH, STUDENT, { [Q(1)]: { option_id: O(1, 2) }, [Q(2)]: { option_id: O(2, 2) }, [Q(3)]: { option_id: O(3, 2) }, [Q(4)]: { option_id: O(4, 2) }, [Q(5)]: { option_id: O(5, 1) } }]);
  const s = strandOf(await mine());
  assert.equal(s.answered, 6); assert.equal(s.correct, 2, 'Q5 (challenge) and Q6 (quiz); Q1–Q4 now wrong');
});

test('Revise: an answer the same day the answer was seen does not count; 2 days later it does', async () => {
  await set('features.revision', true);
  // Q4 is a mistake collected from the challenge just now: the student saw its answer today.
  await db.query(`insert into private.revision_collected (source, source_id, user_id, collected_at) values ('challenge', $1, $2, now()) on conflict do nothing`, [CH, STUDENT]);
  await db.query(`insert into public.revision_items (user_id, question_id, source, source_id, due_on) values ($1, $2, 'challenge', $3, private.accra_today())
                  on conflict (user_id, question_id) do update set due_on = private.accra_today(), interval_days = 0`, [STUDENT, Q(4), CH]);
  const r1 = ok(await student.rpc('revision_answer', { p_question: Q(4), p_response: { option_id: O(4, 1) } }));
  assert.equal(r1.correct, true);
  assert.equal(strandOf(await mine()).correct, 2, 'right in Revise the same day: still counted as the challenge’s wrong answer');
  let row = (await db.query(`select seen_at is not null seen, counted_at from private.readiness_revise where user_id = $1 and question_id = $2`, [STUDENT, Q(4)])).rows[0];
  assert.equal(row.seen, true); assert.equal(row.counted_at, null);
  // One day later (yesterday's view): still too soon.
  await db.query(`update private.revision_collected set collected_at = now() - interval '1 day' where source_id = $1 and user_id = $2`, [CH, STUDENT]);
  await db.query(`update private.readiness_revise set seen_at = now() - interval '1 day' where user_id = $1 and question_id = $2`, [STUDENT, Q(4)]);
  await db.query(`update public.revision_items set due_on = private.accra_today() where user_id = $1 and question_id = $2`, [STUDENT, Q(4)]);
  ok(await student.rpc('revision_answer', { p_question: Q(4), p_response: { option_id: O(4, 1) } }));
  assert.equal(strandOf(await mine()).correct, 2, '1 day after seeing the answer: not counted');
  // Two days later: counts.
  await db.query(`update private.revision_collected set collected_at = now() - interval '2 days' where source_id = $1 and user_id = $2`, [CH, STUDENT]);
  await db.query(`update private.readiness_revise set seen_at = now() - interval '2 days' where user_id = $1 and question_id = $2`, [STUDENT, Q(4)]);
  await db.query(`update public.revision_items set due_on = private.accra_today() where user_id = $1 and question_id = $2`, [STUDENT, Q(4)]);
  ok(await student.rpc('revision_answer', { p_question: Q(4), p_response: { option_id: O(4, 1) } }));
  assert.equal(strandOf(await mine()).correct, 3, '2 days after seeing the answer: the right Revise answer counts');
  row = (await db.query(`select counted_at is not null counted, counted_correct from private.readiness_revise where user_id = $1 and question_id = $2`, [STUDENT, Q(4)])).rows[0];
  assert.deepEqual(row, { counted: true, counted_correct: true });
  // The day boundary is by calendar day in Accra, and learners cannot read this table.
  const d = (await db.query(`select private.revise_answer_counts('2026-12-10 23:59+00', '2026-12-12 00:01+00') a, private.revise_answer_counts('2026-12-10 00:01+00', '2026-12-11 23:59+00') b`)).rows[0];
  assert.deepEqual(d, { a: true, b: false });
  denied(await student.from('readiness_revise').select('*'), 'private table');
});

test('"Revise this" shows only due questions from that strand', async () => {
  await db.query(`insert into public.revision_items (user_id, question_id, source, source_id, due_on) values ($1, $2, 'challenge', $3, private.accra_today()), ($1, $4, 'challenge', $3, private.accra_today())
                  on conflict (user_id, question_id) do update set due_on = private.accra_today()`, [STUDENT, Q(5), CH, Q(7)]);
  const inStrand = ok(await student.rpc('revision_today', { p_strand: STRAND }));
  assert.ok(inStrand.questions.some((q) => q.id === Q(5)));
  // Q2 is in a quiz still open: never offered, even when due.
  await db.query(`insert into public.revision_items (user_id, question_id, source, source_id, due_on) values ($1, $2, 'challenge', $3, private.accra_today()) on conflict do nothing`, [STUDENT, Q(2), CH]);
  assert.ok(!ok(await student.rpc('revision_today', { p_strand: STRAND })).questions.some((q) => q.id === Q(2)), 'a question in an open quiz is held back');
  assert.ok(!inStrand.questions.some((q) => q.id === Q(7)), 'Q7 is tagged in another strand');
  assert.equal(inStrand.strand.id, STRAND);
  // Q7 shows under its own strand (the unfiltered list is capped at the daily limit, so it may hold other questions).
  const otherStrand = (await db.query(`select parent_id from public.curriculum_items where id = $1`, [OTHER])).rows[0].parent_id;
  assert.ok(ok(await student.rpc('revision_today', { p_strand: otherStrand })).questions.some((q) => q.id === Q(7)));
  assert.ok(strandOf(await mine()).due >= 1);
});

test('class view: the class teacher and admins see the weakest strands; others are refused', async () => {
  const d = ok(await teacher.rpc('class_readiness', { p_class: CLASS }));
  const w = d.weakest.find((x) => x.id === STRAND);
  assert.ok(w, 'the strand has 6 answers');
  assert.equal(w.answers, 6); assert.equal(w.students, 1);
  assert.ok(w.most_missed && w.most_missed.wrong >= 1);
  assert.ok(w.questions.every((q) => typeof q.prompt === 'string'));
  assert.ok(d.weakest.length <= 5);
  ok(await admin.rpc('class_readiness', { p_class: CLASS }));
  denied(await otherTeacher.rpc('class_readiness', { p_class: CLASS }), 'another teacher');
  denied(await student.rpc('class_readiness', { p_class: CLASS }), 'a learner');
  denied(await anon.rpc('class_readiness', { p_class: CLASS }), 'a visitor');
  // "Add to a daily challenge" never offers a question in a quiz still open (A2 is open and uses Q1–Q3).
  assert.ok(!w.questions.some((q) => [Q(1), Q(2), Q(3)].includes(q.id)));
});

test('CSV import: the curriculum column tags new questions; unknown codes and the switch off are refused', async () => {
  await set('features.teacher_tools', true);
  const code = (await db.query(`select code from public.curriculum_items where id = $1`, [S2])).rows[0].code;
  const row = (n, curriculum) => ({ row: n, type: 'multiple_choice', prompt: `Imported readiness ${n}`, difficulty: 'easy', marks: 1, tags: [], options: [{ label: 'A' }, { label: 'B' }], key: { correct_index: [0] }, curriculum });
  const found = ok(await teacher.rpc('resolve_curriculum_codes', { p_codes: [code.toUpperCase(), 'nope 9.9.9'] }));
  assert.equal(found.find((f) => f.code === code.toUpperCase()).matches, 1);
  assert.equal(found.find((f) => f.code === 'nope 9.9.9').matches, 0);
  denied(await anon.rpc('resolve_curriculum_codes', { p_codes: [code] }));
  denied(await teacher.rpc('import_questions', { p_bank: BANK, p_rows: [row(2, [code]), row(3, ['nope 9.9.9'])] }), 'unknown code: nothing added');
  assert.equal((await db.query(`select count(*)::int n from public.questions where bank_id = $1 and prompt like 'Imported readiness%'`, [BANK])).rows[0].n, 0);
  assert.equal(ok(await teacher.rpc('import_questions', { p_bank: BANK, p_rows: [row(2, [`  ${code.toUpperCase()} `]), row(3, [])] })), 2);
  const tagged = (await db.query(`select q.prompt, k.item_id from public.questions q left join public.question_curriculum_links k on k.question_id = q.id where q.bank_id = $1 and q.prompt like 'Imported readiness%' order by q.prompt`, [BANK])).rows;
  assert.deepEqual(tagged.map((t) => t.item_id), [S2, null]);
  await set('features.readiness', false);
  const r = await teacher.rpc('import_questions', { p_bank: BANK, p_rows: [row(4, [code])] });
  denied(r, 'switch off'); assert.match(r.error.message, /not switched on/);
  ok(await teacher.rpc('import_questions', { p_bank: BANK, p_rows: [row(4, [])] }), 'without codes the import still works');
});
