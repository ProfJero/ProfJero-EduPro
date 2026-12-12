import { test, expect } from '@playwright/test';
import { asUser } from './helpers';

const DB_URL = process.env.DB_URL ?? 'postgresql://postgres:postgres@127.0.0.1:54322/postgres';

test('3.4 Readiness: bulk tagging, codes download, CSV import with codes, the learner page and the class view', async ({ browser }) => {
  test.setTimeout(150_000);
  const pg = (await import('pg')).default;
  const db = new pg.Client({ connectionString: DB_URL });
  await db.connect();
  const TEACHER = '00000000-0000-4000-a000-000000000006'; const STUDENT = '00000000-0000-4000-a000-000000000007';
  const CLASS = '00000000-0000-4000-c000-000000000010';
  const BANK = '00000000-0000-4000-e000-0000000035b0';
  const Q = (i: number) => `00000000-0000-4000-e100-0000000035${String(i).padStart(2, '0')}`;
  const O = (i: number, j: number) => `00000000-0000-4000-e200-00000035${String(i).padStart(2, '0')}${j}0`;
  const QUIZ = '00000000-0000-4000-e300-000000003501'; const ATT = '00000000-0000-4000-e500-000000003501';
  const cur = (await db.query(`
    select s.id subject, s.title subject_title, st.id strand, st.code strand_code, ss.id sub, ss.code sub_code, ss.title sub_title
      from public.curriculum_items ss join public.curriculum_items st on st.id = ss.parent_id join public.curriculum_items s on s.id = st.parent_id
     where ss.kind = 'sub_strand' and st.code = 'mathematics 1.1' order by ss.code limit 1`)).rows[0];
  await db.query(`insert into public.question_banks (id, title, owner_id) values ($1, 'Readiness E2E bank', $2)`, [BANK, TEACHER]);
  for (let i = 1; i <= 6; i++) {
    await db.query(`insert into public.questions (id, bank_id, type, prompt) values ($1, $2, 'multiple_choice', $3)`, [Q(i), BANK, `Readiness E2E question ${i}?`]);
    await db.query(`insert into public.question_options (id, question_id, label, position) values ($1, $3, 'Right', 0), ($2, $3, 'Wrong', 1)`, [O(i, 1), O(i, 2), Q(i)]);
    await db.query(`insert into public.question_answer_keys (question_id, answer) values ($1, $2)`, [Q(i), { correct: [O(i, 1)] }]);
  }
  // A closed quiz with released results: the student got 2 of 6 right.
  await db.query(`insert into public.assessments (id, title, kind, class_id, status, max_attempts, results_visibility, closes_at, created_by)
                  values ($1, 'Readiness E2E quiz', 'quiz', $2, 'published', 1, 'after_close', now() - interval '1 hour', $3)`, [QUIZ, CLASS, TEACHER]);
  await db.query(`insert into public.assessment_attempts (id, assessment_id, user_id, attempt_no, status, started_at, submitted_at) values ($1, $2, $3, 1, 'graded', now() - interval '3 hours', now() - interval '2 hours')`, [ATT, QUIZ, STUDENT]);
  for (let i = 1; i <= 6; i++) {
    await db.query(`insert into public.assessment_questions (assessment_id, question_id, position) values ($1, $2, $3)`, [QUIZ, Q(i), i]);
    await db.query(`insert into public.attempt_answers (attempt_id, question_id, response, is_correct) values ($1, $2, $3, $4)`, [ATT, Q(i), { option_id: O(i, i <= 2 ? 1 : 2) }, i <= 2]);
  }
  await db.query(`update public.platform_settings set value = 'true' where key in ('features.readiness', 'features.teacher_tools', 'features.daily_challenges')`);
  try {
    const { page: t, ctx: tc } = await asUser(browser, 'schoolteacher@profjero.test');
    await t.setViewportSize({ width: 390, height: 844 });

    // 1. Bulk tagging: all 6 questions get one sub-strand, shown with its code.
    await t.goto('/teach/curriculum-tags');
    await t.getByTestId('tag-source').selectOption(BANK);
    await expect(t.getByTestId('tag-row')).toHaveCount(6);
    await t.getByTestId('tag-untagged').check();
    const picker = t.getByTestId('curriculum-picker').last();
    await picker.getByTestId('pick-subject').selectOption(cur.subject);
    await picker.getByTestId('pick-strand').selectOption(cur.strand);
    await expect(picker.getByTestId('pick-sub-strand')).toContainText(`${cur.sub_code} · ${cur.sub_title}`);
    await picker.getByTestId('pick-sub-strand').selectOption(cur.sub);
    await t.getByTestId('tag-select-all').click();
    await t.getByTestId('tag-apply').click();
    await expect(t.getByText('Tagged 6 questions')).toBeVisible();
    await t.getByTestId('tag-untagged').uncheck();
    await expect(t.getByTestId('curriculum-tag')).toHaveCount(6);
    await expect(t.getByTestId('curriculum-tag').first()).toContainText(cur.sub_code);
    expect((await db.query(`select count(*)::int n from public.question_curriculum_links where question_id = any($1) and item_id = $2`, [[1, 2, 3, 4, 5, 6].map(Q), cur.sub])).rows[0].n).toBe(6);

    // 2. "Download curriculum codes" for the subject.
    await t.getByTestId('codes-subject').selectOption(cur.subject);
    const [dl] = await Promise.all([t.waitForEvent('download'), t.getByTestId('codes-download').click()]);
    expect(dl.suggestedFilename()).toMatch(/^curriculum-codes-.*\.csv$/);
    const text = await (await import('node:fs/promises')).readFile((await dl.path())!, 'utf8');
    expect(text.split('\r\n')[0]).toBe('﻿subject,strand_code,strand,sub_strand_code,sub_strand');
    expect(text).toContain(cur.sub_code);

    // 3. CSV import with a curriculum column: an unknown code is caught before importing; a known one tags the question.
    await t.goto(`/teach/banks/${BANK}`);
    await t.getByRole('button', { name: 'Import from CSV' }).click();
    const dlg = t.getByRole('dialog');
    await expect(dlg.getByTestId('download-codes')).toBeVisible();
    const csv = (code: string) => Buffer.from(`type,question,a,b,correct,curriculum\r\nMultiple choice,Imported readiness E2E?,Yes,No,A,${code}\r\n`);
    await dlg.getByTestId('csv-input').setInputFiles({ name: 'q.csv', mimeType: 'text/csv', buffer: csv('nope 9.9.9') });
    await expect(dlg.getByTestId('row-bad')).toContainText('curriculum code “nope 9.9.9” was not found');
    await expect(dlg.getByTestId('import-run')).toBeDisabled();
    await dlg.getByTestId('csv-input').setInputFiles({ name: 'q.csv', mimeType: 'text/csv', buffer: csv(cur.sub_code.toUpperCase()) });
    await expect(dlg.getByTestId('row-ok')).toHaveCount(1);
    await dlg.getByTestId('import-run').click();
    await expect(dlg).toHaveCount(0);
    expect((await db.query(`select k.item_id from public.questions q join public.question_curriculum_links k on k.question_id = q.id where q.bank_id = $1 and q.prompt = 'Imported readiness E2E?'`, [BANK])).rows.map((r) => r.item_id)).toEqual([cur.sub]);

    // 4. The class view: this strand is among the weakest, with "Add to a daily challenge".
    await t.goto(`/teach/classes/${CLASS}?tab=readiness`);
    const weak = t.getByTestId('class-weak-strand').filter({ hasText: cur.strand_code });
    await expect(weak).toContainText('33%');
    await expect(weak).toContainText('2 of 6 answers right');
    await expect(weak.getByTestId('readiness-add-challenge')).toBeVisible();
    await tc.close();

    // 5. The learner's Readiness page: red, 2 of 6, with the sub-strand breakdown.
    const { page: s, ctx: sc } = await asUser(browser, 'student@profjero.test');
    await s.setViewportSize({ width: 390, height: 844 });
    await s.goto('/learn');
    await expect(s.locator('a[href="/learn/readiness"]').first()).toBeAttached(); // in the menu
    await s.goto('/learn/readiness');
    const card = s.getByTestId('readiness-strand').filter({ hasText: cur.strand_code });
    await expect(card).toHaveAttribute('data-band', 'red');
    await expect(card).toContainText('33% · Needs work');
    await expect(card).toContainText('2 of 6 questions right');
    await card.getByRole('button').first().click();
    await expect(card.getByTestId('readiness-subs')).toContainText(cur.sub_code);
    await sc.close();
  } finally {
    await db.query(`update public.platform_settings set value = 'false' where key in ('features.readiness', 'features.teacher_tools', 'features.daily_challenges')`);
    await db.query(`delete from public.assessments where id = $1`, [QUIZ]);
    await db.query(`delete from public.questions where bank_id = $1`, [BANK]);
    await db.query(`delete from public.question_banks where id = $1`, [BANK]);
    await db.end();
  }
});
