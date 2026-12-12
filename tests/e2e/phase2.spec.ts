import { test, expect } from '@playwright/test';
import { asUser, localDateTime, toast } from './helpers';

test('2.1 Daily challenges: teacher fills days, learner takes today’s from Home, sees answers, the board and hides their name', async ({ browser }) => {
  test.setTimeout(120_000);
  const pg = (await import('pg')).default;
  const db = new pg.Client({ connectionString: process.env.DB_URL ?? 'postgresql://postgres:postgres@127.0.0.1:54322/postgres' });
  await db.connect();
  const SCHOOL = '00000000-0000-4000-b000-000000000001'; const CLASS = '00000000-0000-4000-c000-000000000010';
  const BANK = '00000000-0000-4000-e000-0000000031b0';
  const id = (k: string, i: number) => `00000000-0000-4000-${k}-0000000031${String(i).padStart(2, '0')}`;
  await db.query(`insert into public.question_banks (id, title, owner_id, school_id) values ($1, 'E2E daily bank', '00000000-0000-4000-a000-000000000006', $2) on conflict do nothing`, [BANK, SCHOOL]);
  for (let i = 1; i <= 5; i++) {
    await db.query(`insert into public.questions (id, bank_id, type, prompt, explanation) values ($1, $2, 'multiple_choice', $3, 'The right one is Yes.') on conflict do nothing`, [id('e100', i), BANK, `Daily question ${i}?`]);
    await db.query(`insert into public.question_options (id, question_id, label, position) values ($1, $3, 'Yes', 0), ($2, $3, 'No', 1) on conflict do nothing`, [id('e200', i), id('e201', i), id('e100', i)]);
    await db.query(`insert into public.question_answer_keys (question_id, answer) values ($1, $2) on conflict do nothing`, [id('e100', i), { correct: [id('e200', i)] }]);
  }
  await db.query(`delete from public.daily_challenges where class_id = $1`, [CLASS]);
  await db.query(`update public.platform_settings set value = 'true' where key = 'features.daily_challenges'`);
  try {
    const { page: t, ctx: tc } = await asUser(browser, 'schoolteacher@profjero.test');
    await t.goto(`/teach/classes/${CLASS}?tab=challenges`);
    await t.getByTestId('challenge-bank').selectOption(BANK);
    await t.getByTestId('challenge-fill').click();
    await expect(t.getByTestId('challenge-list').locator('li')).not.toHaveCount(0);
    // Fill covers school days only; at a weekend, add today's challenge so the rest of the test can run.
    const weekend = (await db.query(`select extract(isodow from private.accra_today()) >= 6 w`)).rows[0].w;
    if (weekend) {
      await db.query(`insert into public.daily_challenges (class_id, bank_id, title, day, opens_at, closes_at, question_ids, created_by)
        select class_id, bank_id, title, private.accra_today(), now(), now() + interval '1 hour', question_ids, created_by
          from public.daily_challenges where class_id = $1 order by day limit 1 on conflict (class_id, day) do nothing`, [CLASS]);
      await t.reload();
    }
    await expect(t.getByTestId('challenge-list')).toContainText('Today');
    await tc.close();
    // Whatever time the test runs, make today's challenge open now.
    await db.query(`update public.daily_challenges set opens_at = now() - interval '1 minute', closes_at = now() + interval '1 hour' where class_id = $1 and day = private.accra_today()`, [CLASS]);

    const { page: l, ctx: lc } = await asUser(browser, 'student@profjero.test');
    await l.goto('/learn');
    const card = l.getByTestId('today-challenge');
    await expect(card).toContainText('practice');
    await card.getByRole('link').first().click();
    await expect(l.getByText('Daily challenge · practice only')).toBeVisible();
    const qs = l.getByRole('radiogroup');
    await expect(qs).toHaveCount(5);
    for (let i = 0; i < 4; i++) await qs.nth(i).getByText('Yes').click();
    await qs.nth(4).getByText('No').click();
    await l.getByTestId('challenge-submit').click();
    await expect(l.getByTestId('challenge-result')).toContainText('4 / 5');
    // Right or wrong now; the answers and explanations only once the challenge closes for the class.
    await expect(l.getByTestId('answers-open-note')).toHaveText(/^Answers and explanations open at \d{1,2}(:\d\d)? (am|pm)\.$/);
    await expect(l.getByText('Correct answer: Yes')).toHaveCount(0);
    await expect(l.getByText('The right one is Yes.')).toHaveCount(0);
    await db.query(`update public.daily_challenges set opens_at = now() - interval '2 hours', closes_at = now() - interval '1 minute' where class_id = $1 and day = private.accra_today()`, [CLASS]);
    await l.reload();
    await expect(l.getByText('Correct answer: Yes')).toBeVisible();
    await expect(l.getByText('The right one is Yes.').first()).toBeVisible();
    await expect(l.getByTestId('answers-open-note')).toHaveCount(0);
    await expect(l.getByTestId('my-rank')).toHaveText(/You’re 1st this week · 40 points/);
    await expect(l.getByTestId('challenge-board')).toContainText('Kofi A. (you)');
    await l.getByTestId('hide-name').click(); // controlled box: it ticks on the next render
    await expect(l.getByTestId('hide-name')).toBeChecked();
    // Nothing in the gradebook: the grades page has no daily challenge.
    await l.goto('/learn/grades');
    await expect(l.getByText('Daily question 1?')).toHaveCount(0);
    await lc.close();

    // The teacher sees the real short name, marked hidden from students.
    const { page: t2, ctx: tc2 } = await asUser(browser, 'schoolteacher@profjero.test');
    await t2.goto(`/teach/classes/${CLASS}?tab=challenges`);
    await expect(t2.getByTestId('challenge-board')).toContainText('Kofi A.');
    await expect(t2.getByTestId('challenge-board')).toContainText('hidden from students');
    await expect(t2.getByTestId('challenge-list')).toContainText('1 took part, average 80%');
    await tc2.close();
  } finally {
    await db.query(`update public.platform_settings set value = 'false' where key = 'features.daily_challenges'`);
    await db.query(`update public.learner_prefs set hide_name = false where user_id = '00000000-0000-4000-a000-000000000007'`);
    await db.end();
  }
});

test('2.2 Timetable: leader schedules a group meeting, member sees it in My week, adds an own event and turns a reminder type off', async ({ browser }) => {
  test.setTimeout(120_000);
  const pg = (await import('pg')).default;
  const db = new pg.Client({ connectionString: process.env.DB_URL ?? 'postgresql://postgres:postgres@127.0.0.1:54322/postgres' });
  await db.connect();
  const PY = '00000000-0000-4000-d000-000000000001'; const G = '00000000-0000-4000-cf00-000000000302';
  const LEADER = '00000000-0000-4000-a000-000000000003'; const MEMBER = '00000000-0000-4000-a000-000000000004';
  for (const u of [LEADER, MEMBER]) {
    await db.query(`insert into public.course_enrolments (course_id, user_id) values ($1, $2) on conflict (course_id, user_id) do update set status = 'active'`, [PY, u]);
  }
  await db.query(`insert into public.study_groups (id, course_id, name, created_by) values ($1, $2, 'E2E timetable group', '00000000-0000-4000-a000-000000000002') on conflict do nothing`, [G, PY]);
  await db.query(`insert into public.study_group_members (group_id, user_id, role) values ($1, $2, 'leader'), ($1, $3, 'member') on conflict do nothing`, [G, LEADER, MEMBER]);
  await db.query(`delete from public.personal_events where user_id = $1`, [MEMBER]);
  await db.query(`update public.platform_settings set value = 'true' where key = 'features.timetable'`);
  try {
    // The leader schedules a meeting in two hours.
    const { page: l, ctx: lc } = await asUser(browser, 'learner@profjero.test');
    await l.goto(`/connect/groups/${G}`);
    const card = l.getByTestId('group-meetings');
    await card.getByRole('button', { name: 'Schedule a meeting' }).click();
    await l.getByTestId('meeting-title').fill('Plan our science project');
    await l.getByTestId('meeting-at').fill(localDateTime(120));
    await l.getByTestId('meeting-save').click();
    await toast(l, /scheduled/i);
    await lc.close();

    // The member: no schedule button, the meeting in the list, a notification, and My week shows it.
    const { page: m, ctx: mc } = await asUser(browser, 'learner2@profjero.test');
    await m.goto(`/connect/groups/${G}`);
    await expect(m.getByTestId('group-meetings').getByRole('button', { name: 'Schedule a meeting' })).toHaveCount(0);
    await m.getByTestId('group-meetings-show').click();
    await expect(m.getByTestId('group-meetings-list')).toContainText('Plan our science project');

    await m.goto('/calendar');
    await m.getByTestId('view-week').click();
    await expect(m.getByTestId('week-view')).toContainText('Plan our science project');

    // An own event, only for them.
    await m.getByTestId('add-my-event').click();
    await m.getByTestId('my-event-title').fill('Maths revision');
    await m.getByTestId('my-event-weekly').check();
    await m.getByTestId('my-event-save').click();
    await toast(m, 'Added to your timetable');
    await expect(m.getByTestId('week-view')).toContainText('Maths revision');
    const own = await db.query(`select count(*)::int n, bool_and(repeat_weekly) w from public.personal_events where user_id = $1`, [MEMBER]);
    expect(own.rows[0]).toEqual({ n: 1, w: true });

    // Reminder types: all on; turning group meetings off is saved.
    await m.goto('/settings?tab=notifications');
    const box = m.getByTestId('remind-meetings');
    await expect(box).toBeChecked();
    await box.click();
    await expect(box).not.toBeChecked();
    await expect.poll(async () => (await db.query(`select remind_meetings from public.learner_prefs where user_id = $1`, [MEMBER])).rows[0]?.remind_meetings).toBe(false);
    await mc.close();
  } finally {
    await db.query(`update public.platform_settings set value = 'false' where key = 'features.timetable'`);
    await db.query(`delete from public.personal_events where user_id = $1`, [MEMBER]);
    await db.query(`update public.learner_prefs set remind_meetings = true where user_id = $1`, [MEMBER]);
    await db.end();
  }
});

test('2.3 Rankings: a lesson earns XP once, the learner sees their place and "Resets Monday", hides their name; the teacher sees everyone', async ({ browser }) => {
  test.setTimeout(120_000);
  const pg = (await import('pg')).default;
  const db = new pg.Client({ connectionString: process.env.DB_URL ?? 'postgresql://postgres:postgres@127.0.0.1:54322/postgres' });
  await db.connect();
  const CLASS = '00000000-0000-4000-c000-000000000010'; const KOFI = '00000000-0000-4000-a000-000000000007';
  const COURSE = '00000000-0000-4000-d000-000000000001';
  await db.query(`update public.platform_settings set value = 'true' where key = 'features.xp_rankings'`);
  await db.query(`delete from public.xp_events where user_id = $1`, [KOFI]);
  await db.query(`update public.learner_prefs set hide_name = false where user_id = $1`, [KOFI]);
  try {
    // A lesson completed twice gives XP once.
    const lesson = (await db.query(`select id from public.lessons where course_id = $1 and status = 'published' order by position limit 1`, [COURSE])).rows[0].id;
    for (let i = 0; i < 2; i++) await db.query(`insert into public.learning_activity (user_id, kind, course_id, lesson_id) values ($1, 'lesson_completed', $2, $3)`, [KOFI, COURSE, lesson]);
    expect((await db.query(`select sum(points)::int s from public.xp_events where user_id = $1`, [KOFI])).rows[0].s).toBe(10);

    const { page: l, ctx: lc } = await asUser(browser, 'student@profjero.test');
    await l.goto(`/learn/classes/${CLASS}`);
    await l.getByRole('tab', { name: 'Rankings' }).click();
    const card = l.getByTestId('class-rankings');
    await expect(card.getByTestId('rank-resets')).toHaveText('Resets Monday');
    await expect(card.getByTestId('my-xp-rank')).toHaveText('You’re 1st this week · 10 XP');
    await expect(card.getByTestId('rank-list')).toContainText('Kofi A. (you)');
    await card.getByTestId('rank-all').click();
    await expect(card.getByTestId('my-xp-rank')).toContainText('of all time');
    await expect(card.getByTestId('rank-resets')).toHaveCount(0);
    await card.getByTestId('rank-hide-name').click();
    await expect(card.getByTestId('rank-hide-name')).toBeChecked();
    await expect.poll(async () => (await db.query(`select hide_name from public.learner_prefs where user_id = $1`, [KOFI])).rows[0]?.hide_name).toBe(true);
    await lc.close();

    const { page: t, ctx: tc } = await asUser(browser, 'schoolteacher@profjero.test');
    await t.goto(`/teach/classes/${CLASS}?tab=rankings`);
    const tcard = t.getByTestId('class-rankings');
    await expect(tcard.getByTestId('rank-list')).toContainText('Kofi A.');
    await expect(tcard.getByTestId('rank-list')).toContainText('hidden from students');
    await expect(tcard.getByTestId('my-xp-rank')).toHaveCount(0);
    await tc.close();
  } finally {
    await db.query(`update public.platform_settings set value = 'false' where key = 'features.xp_rankings'`);
    await db.query(`update public.learner_prefs set hide_name = false where user_id = $1`, [KOFI]);
    await db.end();
  }
});

test('2.4 Revise: Home shows what is due; one at a time, wrong shows the answer and explanation, right comes back later; the teacher sees the exam default', async ({ browser }) => {
  test.setTimeout(120_000);
  const pg = (await import('pg')).default;
  const db = new pg.Client({ connectionString: process.env.DB_URL ?? 'postgresql://postgres:postgres@127.0.0.1:54322/postgres' });
  await db.connect();
  const KOFI = '00000000-0000-4000-a000-000000000007'; const TEACHER = '00000000-0000-4000-a000-000000000006';
  const BANK = '00000000-0000-4000-e000-0000000025b0';
  const id = (k: string, i: number) => `00000000-0000-4000-${k}-0000000025${String(i).padStart(2, '0')}`;
  await db.query(`insert into public.question_banks (id, title, owner_id, school_id) values ($1, 'E2E revise bank', $2, '00000000-0000-4000-b000-000000000001') on conflict do nothing`, [BANK, TEACHER]);
  for (let i = 1; i <= 2; i++) {
    await db.query(`insert into public.questions (id, bank_id, type, prompt, explanation) values ($1, $2, 'multiple_choice', $3, 'Plants make food in the leaves.') on conflict do nothing`, [id('e100', i), BANK, `Where do plants make food? (${i})`]);
    await db.query(`insert into public.question_options (id, question_id, label, position) values ($1, $3, 'Leaves', 0), ($2, $3, 'Roots', 1) on conflict do nothing`, [id('e200', i), id('e201', i), id('e100', i)]);
    await db.query(`insert into public.question_answer_keys (question_id, answer) values ($1, $2) on conflict do nothing`, [id('e100', i), { correct: [id('e200', i)] }]);
    await db.query(`insert into public.revision_items (user_id, question_id, source, source_id, due_on) values ($1, $2, 'assessment', $2, private.accra_today()) on conflict (user_id, question_id) do update set due_on = private.accra_today(), interval_days = 0`, [KOFI, id('e100', i)]);
  }
  await db.query(`update public.platform_settings set value = 'true' where key = 'features.revision'`);
  try {
    const { page: l, ctx: lc } = await asUser(browser, 'student@profjero.test');
    await l.goto('/learn');
    const card = l.getByTestId('revise-card');
    await expect(card).toContainText('Revise · 2 questions today');
    await card.getByRole('link').click();
    await expect(l.getByTestId('revise-progress')).toHaveText('Question 1 of 2');
    const qcard = l.getByTestId('revise-question');
    await qcard.getByText('Roots').click();
    await l.getByTestId('revise-check').click();
    await expect(l.getByTestId('revise-result')).toContainText('Not quite. It comes back tomorrow.');
    await expect(l.getByTestId('revise-result')).toContainText('Leaves');
    await expect(l.getByTestId('revise-result')).toContainText('Plants make food in the leaves.');
    await l.getByTestId('revise-next').click();
    await qcard.getByText('Leaves').click();
    await l.getByTestId('revise-check').click();
    await expect(l.getByTestId('revise-result')).toContainText('Right! It comes back tomorrow.');
    await l.getByTestId('revise-next').click();
    await expect(l.getByTestId('revise-done')).toContainText('Done for today: 1 of 2 right');
    const due = (await db.query(`select count(*)::int n from public.revision_items where user_id = $1 and due_on <= private.accra_today() and question_id = any($2)`, [KOFI, [id('e100', 1), id('e100', 2)]])).rows[0].n;
    expect(due).toBe(0);
    await l.goto('/learn');
    await expect(l.getByTestId('revise-card')).toHaveCount(0);
    await lc.close();

    // Teacher: the setting is on for a quiz, off by default for an exam.
    const { page: t, ctx: tc } = await asUser(browser, 'schoolteacher@profjero.test');
    const A = id('e300', 1);
    await db.query(`insert into public.assessments (id, title, kind, class_id, created_by, status) values ($1, 'E2E revise exam', 'exam', '00000000-0000-4000-c000-000000000010', $2, 'draft') on conflict do nothing`, [A, TEACHER]);
    await t.goto(`/teach/assessments/${A}?tab=settings`);
    const box = t.getByTestId('use-for-revision');
    await expect(box).not.toBeChecked();
    await box.check();
    await t.getByRole('button', { name: 'Save settings' }).click();
    await expect.poll(async () => (await db.query(`select use_for_revision from public.assessments where id = $1`, [A])).rows[0].use_for_revision).toBe(true);
    await tc.close();
  } finally {
    await db.query(`update public.platform_settings set value = 'false' where key = 'features.revision'`);
    await db.query(`delete from public.revision_items where user_id = $1`, [KOFI]);
    await db.end();
  }
});

test('2.5 Question analytics: per-question results, who chose what, first/best attempt, and the reteach list goes into a daily challenge once closed', async ({ browser }) => {
  test.setTimeout(120_000);
  const pg = (await import('pg')).default;
  const db = new pg.Client({ connectionString: process.env.DB_URL ?? 'postgresql://postgres:postgres@127.0.0.1:54322/postgres' });
  await db.connect();
  const CLASS = '00000000-0000-4000-c000-000000000010'; const TEACHER = '00000000-0000-4000-a000-000000000006';
  const KOFI = '00000000-0000-4000-a000-000000000007'; const KWAME = '00000000-0000-4000-a000-000000000003';
  const id = (k: string, i: number) => `00000000-0000-4000-${k}-0000000026${String(i).padStart(2, '0')}`;
  const BANK = id('e000', 0); const QUIZ = id('e300', 1);
  await db.query(`insert into public.school_memberships (school_id, user_id, role) values ('00000000-0000-4000-b000-000000000001', $1, 'student') on conflict do nothing`, [KWAME]);
  await db.query(`insert into public.class_enrolments (class_id, user_id, status) values ($1, $2, 'active') on conflict (class_id, user_id) do update set status = 'active'`, [CLASS, KWAME]);
  await db.query(`insert into public.question_banks (id, title, owner_id, school_id) values ($1, 'E2E analytics bank', $2, '00000000-0000-4000-b000-000000000001') on conflict do nothing`, [BANK, TEACHER]);
  await db.query(`insert into public.assessments (id, title, kind, class_id, created_by, status, closes_at, results_visibility, max_attempts)
    values ($1, 'E2E analytics quiz', 'quiz', $2, $3, 'published', now() + interval '1 hour', 'immediate', 2) on conflict do nothing`, [QUIZ, CLASS, TEACHER]);
  for (let i = 1; i <= 6; i++) {
    await db.query(`insert into public.questions (id, bank_id, type, prompt) values ($1, $2, 'multiple_choice', $3) on conflict do nothing`, [id('e100', i), BANK, `Analytics Q${i}: pick Yes`]);
    await db.query(`insert into public.question_options (id, question_id, label, position) values ($1, $3, 'Yes', 0), ($2, $3, 'No', 1) on conflict do nothing`, [id('e200', i), id('e201', i), id('e100', i)]);
    await db.query(`insert into public.question_answer_keys (question_id, answer) values ($1, $2) on conflict do nothing`, [id('e100', i), { correct: [id('e200', i)] }]);
    await db.query(`insert into public.assessment_questions (assessment_id, question_id, position) values ($1, $2, $3) on conflict do nothing`, [QUIZ, id('e100', i), i]);
  }
  const attempt = async (tid: string, user: string, no: number, right: number[], pct: number) => {
    await db.query(`insert into public.assessment_attempts (id, assessment_id, user_id, attempt_no, status, submitted_at) values ($1, $2, $3, $4, 'graded', now())`, [tid, QUIZ, user, no]);
    for (let i = 1; i <= 6; i++) {
      const ok = right.includes(i);
      await db.query(`insert into public.attempt_answers (attempt_id, question_id, response, is_correct, awarded_marks) values ($1, $2, $3, $4, $5)`,
        [tid, id('e100', i), { option_id: ok ? id('e200', i) : id('e201', i) }, ok, ok ? 1 : 0]);
    }
    await db.query(`insert into public.assessment_results (attempt_id, assessment_id, user_id, score, max_score, percentage) values ($1, $2, $3, 0, 6, $4)`, [tid, QUIZ, user, pct]);
  };
  await attempt(id('e400', 1), KOFI, 1, [6], 17); // first attempt: only Q6 right
  await attempt(id('e400', 2), KOFI, 2, [1, 2, 3, 4, 5, 6], 100);
  await attempt(id('e400', 3), KWAME, 1, [1, 6], 33);
  await db.query(`update public.platform_settings set value = 'true' where key in ('features.question_analytics', 'features.daily_challenges')`);
  const day = (await db.query(`select (private.accra_today() + 3)::text d`)).rows[0].d;
  await db.query(`delete from public.daily_challenges where class_id = $1 and day = $2`, [CLASS, day]);
  try {
    const { page: t, ctx: tc } = await asUser(browser, 'schoolteacher@profjero.test');
    await t.goto(`/teach/assessments/${QUIZ}?tab=results`);
    await t.getByTestId('results-view-questions').click();
    await expect(t.getByTestId('question-analytics')).toContainText('2 students · each student’s first attempt');
    await expect(t.getByTestId('qa-question')).toHaveCount(6);
    // Q1: Kwame right, Kofi wrong on his first attempt → 50%. Hardest first: Q2–Q5 at 0%.
    await expect(t.getByTestId('reteach').locator('li')).toHaveCount(5);
    await expect(t.getByTestId('reteach').locator('li').first()).toContainText('0%');
    const q6 = t.getByTestId('qa-question').filter({ hasText: 'Analytics Q6' });
    await expect(q6).toContainText('2 of 2 right');
    const q2 = t.getByTestId('qa-question').filter({ hasText: 'Analytics Q2' });
    await q2.getByTestId('qa-option').filter({ hasText: 'No' }).click();
    await expect(q2.getByTestId('qa-names')).toHaveText('Kofi Appiah, Kwame Owusu');
    // Still open: no "Add to a daily challenge" yet.
    await expect(t.getByTestId('reteach-wait')).toBeVisible();
    await expect(t.getByTestId('reteach-add')).toHaveCount(0);
    // Best attempt: Kofi's second attempt counts.
    await t.getByTestId('qa-mode-best').click();
    await expect(t).toHaveURL(/qmode=best/);
    await expect(t.getByTestId('question-analytics')).toContainText('each student’s best attempt');
    await expect(t.getByTestId('qa-question').filter({ hasText: 'Analytics Q2' })).toContainText('1 of 2 right');
    // Once closed for everyone, the reteach list can become a daily challenge.
    await db.query(`update public.assessments set closes_at = now() - interval '1 minute' where id = $1`, [QUIZ]);
    await t.reload();
    await t.getByTestId('reteach-add').click();
    await t.getByTestId('reteach-day').fill(day);
    await t.getByTestId('reteach-save').click();
    await toast(t, 'Daily challenge scheduled');
    const ch = (await db.query(`select title, cardinality(question_ids) n from public.daily_challenges where class_id = $1 and day = $2`, [CLASS, day])).rows[0];
    expect(ch).toEqual({ title: 'Reteach: E2E analytics quiz', n: 5 });
    await tc.close();
  } finally {
    await db.query(`update public.platform_settings set value = 'false' where key in ('features.question_analytics', 'features.daily_challenges')`);
    await db.query(`delete from public.daily_challenges where class_id = $1 and day = $2`, [CLASS, day]);
    await db.end();
  }
});

test('2.6 Mock exams: the WASSCE template, sections with their own pool and pages, written instructions, the exam pauses offline and gives the time back, Mock grade on the release date', async ({ browser }) => {
  test.setTimeout(150_000);
  const pg = (await import('pg')).default;
  const db = new pg.Client({ connectionString: process.env.DB_URL ?? 'postgresql://postgres:postgres@127.0.0.1:54322/postgres' });
  await db.connect();
  const CLASS = '00000000-0000-4000-c000-000000000010'; const TEACHER = '00000000-0000-4000-a000-000000000006';
  const id = (k: string, i: number) => `00000000-0000-4000-${k}-0000000028${String(i).padStart(2, '0')}`;
  const BANK = id('e000', 0);
  await db.query(`insert into public.question_banks (id, title, owner_id, school_id) values ($1, 'E2E mock bank', $2, '00000000-0000-4000-b000-000000000001') on conflict do nothing`, [BANK, TEACHER]);
  for (let i = 1; i <= 5; i++) {
    await db.query(`insert into public.questions (id, bank_id, type, prompt) values ($1, $2, 'multiple_choice', $3) on conflict do nothing`, [id('e100', i), BANK, `Mock Q${i}: pick Yes`]);
    await db.query(`insert into public.question_options (id, question_id, label, position) values ($1, $3, 'Yes', 0), ($2, $3, 'No', 1) on conflict do nothing`, [id('e200', i), id('e201', i), id('e100', i)]);
    await db.query(`insert into public.question_answer_keys (question_id, answer) values ($1, $2) on conflict do nothing`, [id('e100', i), { correct: [id('e200', i)] }]);
  }
  await db.query(`update public.platform_settings set value = 'true' where key in ('features.mock_exams', 'features.quiz_pages')`);
  let MOCK = '';
  try {
    // Teacher: the template sets up the exam; it has no questions.
    const { page: t, ctx: tc } = await asUser(browser, 'schoolteacher@profjero.test');
    await t.goto('/teach/assessments');
    await t.getByTestId('new-mock').click();
    await expect(t.getByText('Do not copy WAEC past papers.')).toBeVisible();
    await t.getByTestId('mock-title').fill('E2E Science mock');
    await t.getByRole('dialog').getByRole('combobox').selectOption(`class:${CLASS}`);
    await t.getByTestId('create-mock').click();
    await expect(t).toHaveURL(/\/teach\/assessments\/[0-9a-f-]{36}/);
    MOCK = t.url().match(/assessments\/([0-9a-f-]{36})/)![1];
    const a = (await db.query(`select kind, mock, max_attempts, duration_minutes, results_visibility, sections, (select count(*) from public.assessment_questions where assessment_id = $1) n from public.assessments where id = $1`, [MOCK])).rows[0];
    expect([a.kind, a.mock, a.max_attempts, a.duration_minutes, a.results_visibility, Number(a.n)]).toEqual(['exam', true, 1, 180, 'manual', 0]);
    expect(a.sections.map((s: { title: string; instructions: string; pool_size: number | null; best: number | null }) => [s.title, s.instructions, s.pool_size, s.best])).toEqual([['Section A: Objective', '', 40, null], ['Section B: Theory', '', null, 4]]);
    await tc.close();
    // Questions: Section A draws 2 of 3; Section B has 2, the best 1 counts. 5 per page. Results open tomorrow.
    await db.query(`update public.assessments set sections = $2, status = 'published', questions_per_page = 5, results_release_at = now() + interval '1 day' where id = $1`,
      [MOCK, JSON.stringify([{ title: 'Section A: Objective', instructions: '', pool_size: 2 }, { title: 'Section B: Short answers', instructions: '', best: 1 }])]);
    for (let i = 1; i <= 5; i++) await db.query(`insert into public.assessment_questions (assessment_id, question_id, position, section) values ($1, $2, $3, $4)`, [MOCK, id('e100', i), i, i <= 3 ? 1 : 2]);

    const { page: l, ctx: lc } = await asUser(browser, 'student@profjero.test');
    await l.goto(`/learn/assessments/${MOCK}`);
    await expect(l.getByTestId('mock-start')).toContainText('your best 1 answers count');
    await l.getByRole('button', { name: 'Start assessment' }).click();
    // Page 1 is Section A only (2 questions), although 5 fit on a page; its instructions are written from the numbers.
    await expect(l.getByTestId('section-head')).toHaveCount(1);
    await expect(l.getByTestId('section-head')).toContainText('Section A: Objective');
    await expect(l.getByTestId('section-head')).toContainText('Answer all 2 questions.');
    await expect(l.getByTestId('page-of')).toHaveText('Page 1 of 2');
    const g = l.getByRole('radiogroup');
    await expect(g).toHaveCount(2);
    await g.nth(0).getByRole('radio', { name: 'Yes', exact: true }).check();
    // The connection drops: the questions are covered and the timer pauses.
    await lc.setOffline(true);
    await expect(l.getByTestId('mock-paused')).toBeVisible();
    await expect(l.getByRole('timer')).toHaveText('Paused');
    await expect(g).toHaveCount(0);
    await l.waitForTimeout(7000);
    await lc.setOffline(false);
    await expect(l.getByTestId('mock-paused')).toHaveCount(0);
    await toast(l, 'Time added back');
    const tr = (await db.query(`select offline_credit_seconds c from public.assessment_attempts where assessment_id = $1`, [MOCK])).rows[0];
    expect(tr.c).toBeGreaterThanOrEqual(5);
    await g.nth(1).getByRole('radio', { name: 'Yes', exact: true }).check();
    await l.getByRole('button', { name: 'Next' }).click();
    await expect(l.getByTestId('page-of')).toHaveText('Page 2 of 2');
    await expect(l.getByTestId('section-head')).toContainText('Section B: Short answers');
    await expect(l.getByTestId('section-head')).toContainText('Answer any 1 of the 2 questions. Your best 1 count.');
    await expect(g).toHaveCount(2);
    await g.nth(0).getByRole('radio', { name: 'Yes', exact: true }).check();
    await g.nth(1).getByRole('radio', { name: 'No', exact: true }).check();
    await l.getByRole('button', { name: 'Hand in' }).first().click();
    await l.getByTestId('hand-in-confirm').click();
    await expect(l.getByTestId('results-on')).toBeVisible();
    // The release date arrives: results open by themselves, with the Mock grade and section subtotals.
    await db.query(`update public.assessments set results_release_at = now() - interval '1 minute' where id = $1`, [MOCK]);
    await l.reload();
    await expect(l.getByTestId('mock-grade')).toHaveText('Mock grade: A1');
    await expect(l.getByTestId('section-scores')).toContainText('Section A: Objective: 2 / 2');
    await expect(l.getByTestId('section-scores')).toContainText('Section B: Short answers: 1 / 1');
    await lc.close();
  } finally {
    await db.query(`update public.platform_settings set value = 'false' where key in ('features.mock_exams', 'features.quiz_pages')`);
    if (MOCK) await db.query(`delete from public.assessments where id = $1`, [MOCK]);
    await db.end();
  }
});

test('2.7 Live activities: teacher starts a quick question, two students join from the banner, totals arrive live, reveal, projector shows totals and one anonymous written answer', async ({ browser }) => {
  test.setTimeout(150_000);
  const pg = (await import('pg')).default;
  const db = new pg.Client({ connectionString: process.env.DB_URL ?? 'postgresql://postgres:postgres@127.0.0.1:54322/postgres' });
  await db.connect();
  const SCHOOL = '00000000-0000-4000-b000-000000000001'; const CLASS = '00000000-0000-4000-c000-000000000010';
  const KWAME = '00000000-0000-4000-a000-000000000003';
  await db.query(`insert into public.school_memberships (school_id, user_id, role) values ($1, $2, 'student') on conflict do nothing`, [SCHOOL, KWAME]);
  await db.query(`insert into public.class_enrolments (class_id, user_id, status) values ($1, $2, 'active') on conflict (class_id, user_id) do update set status = 'active'`, [CLASS, KWAME]);
  await db.query(`delete from public.live_activities where class_id = $1`, [CLASS]);
  await db.query(`update public.platform_settings set value = 'true' where key = 'features.live_activities'`);
  try {
    const { page: t, ctx: tc } = await asUser(browser, 'schoolteacher@profjero.test');
    await t.goto(`/teach/classes/${CLASS}?tab=activity`);
    await t.getByTestId('q-prompt').fill('Which gas do plants take in?');
    await t.getByTestId('q-opt-0').fill('Oxygen');
    await t.getByTestId('q-opt-1').fill('Carbon dioxide');
    await t.getByRole('radio', { name: 'Choice 2 is right' }).check();
    await t.getByTestId('live-start').click();
    await expect(t).toHaveURL(/\/teach\/activity\//);
    const activity = t.url().split('/activity/')[1];

    const { page: k, ctx: kc } = await asUser(browser, 'student@profjero.test');
    const { page: w, ctx: wc } = await asUser(browser, 'learner@profjero.test');
    for (const s of [k, w]) {
      await s.goto(`/learn/classes/${CLASS}`);
      await s.getByTestId('live-join').click();
      await expect(s.getByTestId('live-item-0')).toContainText('Which gas do plants take in?');
    }
    await k.getByTestId('live-choice-1').click();
    await expect(k.getByTestId('live-wait')).toBeVisible();
    await w.getByTestId('live-choice-0').click();
    await expect(w.getByTestId('live-wait')).toBeVisible();
    await expect(k.getByTestId('live-revealed')).toHaveCount(0); // nothing about classmates before the reveal

    // The teacher's screen fills in live (Realtime), without reloading.
    await expect(t.getByText(/^Quick question · 2 of \d+ answered$/)).toBeVisible({ timeout: 15_000 });
    await expect(t.getByTestId('bar-1')).toContainText('1 · 50%');
    // The projector: totals only.
    const p = await tc.newPage();
    await p.goto(`/teach/activity/${activity}?projector=1`);
    await expect(p.getByTestId('projector')).toContainText('Which gas do plants take in?');
    await expect(p.getByTestId('bar-0')).toContainText('1');
    await expect(p.getByTestId('projector')).not.toContainText('Kofi');
    // Names only on the teacher's device, after a tap.
    await t.getByTestId('names-0').click();
    await expect(t.getByTestId('answers-0')).toContainText('Kofi');

    await t.getByTestId('live-reveal').click();
    await expect(k.getByTestId('live-revealed')).toContainText('You got it right', { timeout: 15_000 });
    await expect(w.getByTestId('live-revealed')).toContainText('Not this time', { timeout: 15_000 });
    await expect(w.getByTestId('live-revealed').getByTestId('bar-1')).toContainText('1 · 50%');
    await expect(p.getByTestId('projector')).toContainText('Carbon dioxide ✓', { timeout: 15_000 });
    await t.getByTestId('live-end').click();
    await expect(k.getByText('This activity has ended')).toBeVisible({ timeout: 15_000 });

    // Exit ticket: a written comment reaches the projector only when shown, and without the name.
    await t.goto(`/teach/classes/${CLASS}?tab=activity`);
    await t.getByTestId('kind-exit').click();
    await t.getByTestId('live-start').click();
    await expect(t).toHaveURL(/\/teach\/activity\//);
    const exit = t.url().split('/activity/')[1];
    await k.goto(`/learn/activity/${exit}`);
    await k.getByTestId('live-item-0').getByTestId('live-choice-1').click();
    await k.getByTestId('live-item-1').getByTestId('live-text').fill('Please explain respiration again');
    await k.getByTestId('live-item-1').getByTestId('live-send').click();
    await expect(k.getByTestId('exit-sent')).toBeVisible();
    await p.goto(`/teach/activity/${exit}?projector=1`);
    await expect(p.getByTestId('projector')).toContainText('What should we go over again?');
    await expect(p.getByTestId('projector')).not.toContainText('respiration');
    await t.getByTestId('names-1').click();
    await expect(t.getByTestId('answers-1')).toContainText('Kofi');
    await t.getByTestId('answers-1').getByTestId('show-answer').click();
    await expect(p.getByTestId('projector-shown')).toContainText('Please explain respiration again', { timeout: 15_000 });
    await expect(p.getByTestId('projector')).not.toContainText('Kofi');
    await t.getByTestId('live-end').click();
    await Promise.all([tc.close(), kc.close(), wc.close()]);
  } finally {
    await db.query(`update public.platform_settings set value = 'false' where key = 'features.live_activities'`);
    await db.query(`delete from public.live_activities where class_id = $1`, [CLASS]);
    await db.end();
  }
});
