import { test, expect } from '@playwright/test';
import { asUser } from './helpers';

test('1.5 Computing Lab: hidden until switched on, then usable — and offline after the first visit', async ({ browser }) => {
  const { page: l, ctx: lc } = await asUser(browser, 'learner@profjero.test');
  await l.goto('/lab');
  await expect(l.getByRole('heading', { name: 'Practical learning and experimentation' })).toBeVisible();
  await expect(l.getByText('Computing Lab')).toHaveCount(0);
  await l.goto('/lab/computing/logic-gates');
  await expect(l.getByText('Computing Lab — coming soon')).toBeVisible();

  const { page: o, ctx: oc } = await asUser(browser, 'owner@profjero.test');
  await o.goto('/lab/computing/machine-cycle');
  await expect(o.getByText('Preview — hidden from learners')).toBeVisible();
  await o.goto('/admin/limits');
  await expect(o.getByTestId('feature-computing_sims')).toBeEnabled();
  await o.getByLabel('Computing Lab on or off').click();
  await expect(o.getByTestId('feature-computing_sims')).toBeChecked();
  await expect(o.getByText(/Computing Lab switched on/)).toBeVisible();

  // The learner's settings refresh on a new load.
  await l.goto('/lab');
  await l.reload();
  await expect(l.getByRole('heading', { name: 'Computing Lab' })).toBeVisible();
  await l.goto('/lab/computing/logic-gates');
  await expect(l.getByText('Extension').first()).toBeVisible();
  await expect(l.getByTestId('gate-output')).toHaveText('0');
  await l.getByRole('button', { name: /Input A is 0/ }).click();
  await l.getByRole('button', { name: /Input B is 0/ }).click();
  await expect(l.getByTestId('gate-output')).toHaveText('1');
  await expect(l.getByTestId('truth-table').locator('tr[aria-current="true"]')).toContainText('111');

  // Fetch–Decode–Execute–Store: run the lesson program to the end.
  await l.getByRole('link', { name: 'Fetch–Decode–Execute–Store cycle' }).click();
  await expect(l.getByRole('heading', { name: 'Fetch–Decode–Execute–Store cycle' })).toBeVisible();
  await expect(l.getByTestId('mem-103')).toHaveText('(empty)');
  for (let i = 0; i < 40 && await l.getByRole('button', { name: 'Step' }).isEnabled(); i++) await l.getByRole('button', { name: 'Step' }).click();
  await expect(l.getByTestId('mem-103')).toHaveText('80');

  // Offline: once the service worker has cached the lab, reload it with the network switched off.
  await l.evaluate(async () => { await navigator.serviceWorker.ready; });
  await l.reload();
  await l.waitForFunction(() => Boolean(navigator.serviceWorker.controller));
  await l.waitForTimeout(1500); // let the lab code be copied into the offline cache
  await lc.setOffline(true);
  await l.goto('/lab/computing/number-converter');
  await expect(l.getByTestId('conversions')).toContainText('0101 0000');
  await lc.setOffline(false);

  await expect(o.getByTestId('feature-computing_sims')).toBeEnabled();
  await o.getByLabel('Computing Lab on or off').click();
  await expect(o.getByTestId('feature-computing_sims')).not.toBeChecked();
  await expect(o.getByText(/Computing Lab switched off/)).toBeVisible();
  await lc.close(); await oc.close();
});

test('1.1 Grade history: switched on by the owner, then the learner pages through results and filters by course', async ({ browser }) => {
  // 22 released quiz results for the learner across two courses (written straight to the local database).
  const pg = (await import('pg')).default;
  const db = new pg.Client({ connectionString: process.env.DB_URL ?? 'postgresql://postgres:postgres@127.0.0.1:54322/postgres' });
  await db.connect();
  await db.query(`
    with a as (
      insert into public.assessments (title, course_id, status, results_visibility, created_by)
      select 'History check ' || lpad(i::text, 2, '0'), case when i % 2 = 0 then '00000000-0000-4000-d000-000000000001'::uuid else '00000000-0000-4000-d000-000000000002'::uuid end,
             'published', 'immediate', '00000000-0000-4000-a000-000000000002'
      from generate_series(1, 22) i returning id, title),
    t as (
      insert into public.assessment_attempts (assessment_id, user_id, attempt_no, status, submitted_at)
      select id, '00000000-0000-4000-a000-000000000003', 1, 'graded', now() - (substring(title from '\\d+$')::int || ' days')::interval from a returning id, assessment_id, submitted_at)
    insert into public.assessment_results (attempt_id, assessment_id, user_id, score, max_score, percentage, passed, graded_at)
    select t.id, t.assessment_id, '00000000-0000-4000-a000-000000000003', 20, 30, 66.67, true, t.submitted_at from t`);
  // A second, lower attempt at the newest quiz → the row shows a "2 attempts" note.
  await db.query(`
    with t as (insert into public.assessment_attempts (assessment_id, user_id, attempt_no, status, submitted_at)
      select id, '00000000-0000-4000-a000-000000000003', 2, 'graded', now() - interval '12 hours' from public.assessments where title = 'History check 01' returning id, assessment_id, submitted_at)
    insert into public.assessment_results (attempt_id, assessment_id, user_id, score, max_score, percentage, passed, graded_at)
    select t.id, t.assessment_id, '00000000-0000-4000-a000-000000000003', 10, 30, 33.33, false, t.submitted_at from t`);
  await db.end();

  const { page: l, ctx: lc } = await asUser(browser, 'learner@profjero.test');
  await l.goto('/learn/grades');
  await expect(l.getByRole('heading', { name: 'My grades' })).toBeVisible();
  await expect(l.getByRole('link', { name: 'Grade history' })).toHaveCount(0);
  await l.goto('/learn/grades/history');
  await expect(l.getByText('Grade history — coming soon')).toBeVisible();

  const { page: o, ctx: oc } = await asUser(browser, 'owner@profjero.test');
  await o.goto('/admin/limits');
  await expect(o.getByTestId('feature-grade_history')).toBeEnabled();
  await o.getByLabel('Grade history on or off').click();
  await expect(o.getByTestId('feature-grade_history')).toBeChecked();

  await l.goto('/learn/grades');
  await l.reload();
  await l.getByRole('link', { name: 'Grade history' }).click();
  await expect(l.getByTestId('history-chart')).toBeVisible();
  const items = l.getByTestId('history-list').locator(':scope > li');
  await expect(items).toHaveCount(20);
  await expect(items.first()).toContainText('History check 01'); // newest first
  const note = items.first().getByTestId('attempts-note');
  await note.getByText('2 attempts').click();
  await expect(note.getByText('Attempt 2')).toBeVisible();
  await expect(note.locator('li').filter({ hasText: 'Attempt 1' })).toContainText('Best — counts');
  await l.getByRole('button', { name: 'Show 20 more' }).click();
  await expect(items).toHaveCount(22);
  await expect(l.getByRole('button', { name: 'Show 20 more' })).toHaveCount(0);
  await l.getByRole('button', { name: 'Python Foundations' }).click();
  await expect(items).toHaveCount(11);
  await expect(items.first()).toContainText('History check 02');

  await o.getByLabel('Grade history on or off').click();
  await expect(o.getByTestId('feature-grade_history')).not.toBeChecked();
  await lc.close(); await oc.close();
});

test('1.7 Extra attempts: teacher closes a stuck attempt, grants two students another try, and the student uses it', async ({ browser }) => {
  const QUIZ = '00000000-0000-4000-e171-000000000001';
  const pg = (await import('pg')).default;
  const db = new pg.Client({ connectionString: process.env.DB_URL ?? 'postgresql://postgres:postgres@127.0.0.1:54322/postgres' });
  await db.connect();
  await db.query(`
    set session_replication_role = replica; -- fixture rows only: skip triggers such as the school-membership check
    insert into public.class_enrolments (class_id, user_id) values ('00000000-0000-4000-c000-000000000010', '00000000-0000-4000-a000-000000000004') on conflict do nothing;
    insert into public.question_banks (id, title, owner_id) values ('00000000-0000-4000-e171-000000000002', 'E2E bank', '00000000-0000-4000-a000-000000000006');
    insert into public.questions (id, bank_id, type, prompt) values ('00000000-0000-4000-e171-000000000003', '00000000-0000-4000-e171-000000000002', 'short_answer', 'What is 45 + 35?');
    insert into public.question_answer_keys (question_id, answer) values ('00000000-0000-4000-e171-000000000003', '{"accepted": ["80"]}');
    insert into public.assessments (id, title, class_id, status, max_attempts, duration_minutes, closes_at, results_visibility, created_by)
      values ('${QUIZ}', 'CPU quiz (E2E)', '00000000-0000-4000-c000-000000000010', 'published', 1, 10, now() + interval '1 day', 'immediate', '00000000-0000-4000-a000-000000000006');
    insert into public.assessment_questions (assessment_id, question_id) values ('${QUIZ}', '00000000-0000-4000-e171-000000000003');
    with t as (insert into public.assessment_attempts (assessment_id, user_id, attempt_no, status, question_order, submitted_at)
      values ('${QUIZ}', '00000000-0000-4000-a000-000000000007', 1, 'graded', array['00000000-0000-4000-e171-000000000003'::uuid], now() - interval '1 hour') returning id)
    insert into public.assessment_results (attempt_id, assessment_id, user_id, score, max_score, percentage, passed) select id, '${QUIZ}', '00000000-0000-4000-a000-000000000007', 0, 1, 0, false from t;
    insert into public.assessment_attempts (assessment_id, user_id, attempt_no, status, question_order)
      values ('${QUIZ}', '00000000-0000-4000-a000-000000000004', 1, 'in_progress', array['00000000-0000-4000-e171-000000000003'::uuid]);
    set session_replication_role = origin;`);
  await db.end();

  const { page: t, ctx: tc } = await asUser(browser, 'schoolteacher@profjero.test');
  await t.goto(`/teach/assessments/${QUIZ}?tab=results`);
  await expect(t.getByText('Kofi Appiah').first()).toBeVisible();
  await expect(t.getByRole('button', { name: /Give another attempt/ })).toHaveCount(0);

  const { page: o, ctx: oc } = await asUser(browser, 'owner@profjero.test');
  await o.goto('/admin/limits');
  await expect(o.getByTestId('feature-extra_attempts')).toBeEnabled();
  await o.getByLabel('Extra attempts on or off').click();
  await expect(o.getByTestId('feature-extra_attempts')).toBeChecked();

  await t.reload();
  await t.getByRole('button', { name: 'Close this attempt' }).first().click();
  await t.getByRole('button', { name: 'Void it' }).click();
  await expect(t.getByText('Attempt voided')).toBeVisible();
  await expect(t.getByText('Void', { exact: true }).first()).toBeVisible();

  await t.getByLabel('Select Kofi Appiah').first().check();
  await t.getByLabel('Select Efua Boateng').first().check();
  await t.getByRole('button', { name: 'Give another attempt (2)' }).click();
  const dlg = t.getByRole('dialog');
  await dlg.getByLabel(/Reason/).fill('Network dropped during quiz');
  await dlg.getByLabel("Don't count the broken attempt").check();
  await dlg.getByRole('button', { name: 'Give attempt' }).click();
  await expect(t.getByText('2 students can try again')).toBeVisible();
  await expect(t.getByTestId('grant-log').locator('li')).toHaveCount(2);
  await expect(t.getByText('Not counted').first()).toBeVisible();

  const { page: s, ctx: sc } = await asUser(browser, 'student@profjero.test');
  await s.goto(`/learn/assessments/${QUIZ}`);
  await expect(s.getByText('Your teacher gave you an extra attempt')).toBeVisible();
  await expect(s.getByText('1 of 2')).toBeVisible();
  await expect(s.getByText('Not counted')).toBeVisible();
  await s.getByRole('button', { name: 'Start new attempt' }).click();
  await expect(s).toHaveURL(/\/learn\/assessments\/attempt\//);

  await o.getByLabel('Extra attempts on or off').click();
  await expect(o.getByTestId('feature-extra_attempts')).not.toBeChecked();
  await tc.close(); await oc.close(); await sc.close();
});

test('1.8a Quiz integrity: notice, watermark, short and long leaves, blocked copy, offline answers kept, teacher timeline', async ({ browser }) => {
  const QUIZ = '00000000-0000-4000-e181-000000000001';
  const Q1 = '00000000-0000-4000-e181-000000000011'; const Q2 = '00000000-0000-4000-e181-000000000012';
  const pg = (await import('pg')).default;
  const db = new pg.Client({ connectionString: process.env.DB_URL ?? 'postgresql://postgres:postgres@127.0.0.1:54322/postgres' });
  await db.connect();
  await db.query(`
    insert into public.question_banks (id, title, owner_id) values ('00000000-0000-4000-e181-000000000002', 'E2E integrity bank', '00000000-0000-4000-a000-000000000006');
    insert into public.questions (id, bank_id, type, prompt) values ('${Q1}', '00000000-0000-4000-e181-000000000002', 'short_answer', 'What is 2 + 2?'), ('${Q2}', '00000000-0000-4000-e181-000000000002', 'short_answer', 'What is 3 + 3?');
    insert into public.question_answer_keys (question_id, answer) values ('${Q1}', '{"accepted": ["4"]}'), ('${Q2}', '{"accepted": ["6"]}');
    insert into public.assessments (id, title, class_id, status, max_attempts, duration_minutes, closes_at, results_visibility, created_by, integrity)
      values ('${QUIZ}', 'Integrity quiz (E2E)', '00000000-0000-4000-c000-000000000010', 'published', 1, 20, now() + interval '1 day', 'immediate', '00000000-0000-4000-a000-000000000006', '{"leave_limit": 2}');
    insert into public.assessment_questions (assessment_id, question_id, position) values ('${QUIZ}', '${Q1}', 0), ('${QUIZ}', '${Q2}', 1);
    update public.platform_settings set value = 'true' where key = 'features.quiz_integrity';`);

  // The student, on a phone.
  const sc = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const s = await sc.newPage();
  const { login } = await import('./helpers');
  await login(s, 'student@profjero.test');
  await s.goto(`/learn/assessments/${QUIZ}`);
  await expect(s.getByText('This quiz records when you leave the page or try to copy.')).toBeVisible();
  await expect(s.getByText('Flags are never an automatic penalty.')).toBeVisible();
  await s.getByRole('button', { name: 'Start assessment' }).click();
  await expect(s).toHaveURL(/\/learn\/assessments\/attempt\//);
  const attemptId = s.url().split('/').pop()!;
  await expect(s.getByTestId('watermark')).toBeAttached();
  await expect(s.getByTestId('watermark')).toContainText('Kofi Appiah');
  await s.getByPlaceholder('Type your answer').fill('4');

  const setVisibility = (state: 'hidden' | 'visible') => s.evaluate((st) => {
    Object.defineProperty(document, 'visibilityState', { value: st, configurable: true });
    Object.defineProperty(document, 'hidden', { value: st === 'hidden', configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
  }, state);
  // A quick glance at a notification: recorded, no warning.
  await setVisibility('hidden');
  await expect(s.getByTestId('questions-hidden')).toBeVisible();
  await setVisibility('visible');
  await expect(s.getByTestId('questions-hidden')).toHaveCount(0);
  await s.waitForTimeout(400);
  await expect(s.getByTestId('leave-warning')).toHaveCount(0);
  // Away for 10 seconds: counts, and the student is warned.
  await setVisibility('hidden');
  await s.evaluate((id) => { const k = `pje:left:${id}`; const v = JSON.parse(localStorage.getItem(k)!); v.at -= 10_000; localStorage.setItem(k, JSON.stringify(v)); }, attemptId);
  await setVisibility('visible');
  await expect(s.getByText('You left the quiz (1 of 2)')).toBeVisible();
  await expect(s.getByText('Your teacher can see this.')).toBeVisible();
  await s.getByTestId('back-to-quiz').click();
  // Copying is blocked.
  expect(await s.evaluate(() => document.dispatchEvent(new Event('copy', { cancelable: true })))).toBe(false);

  // The network drops: the answer is kept on the phone and sent when it returns.
  await s.getByRole('button', { name: 'Next' }).click();
  await sc.setOffline(true);
  await s.getByPlaceholder('Type your answer').fill('6');
  await s.getByRole('button', { name: 'Previous' }).click();
  await expect(s.getByTestId('offline-note')).toBeVisible();
  await s.waitForTimeout(2000);
  expect(await s.evaluate((id) => localStorage.getItem(`pje:attempt:${id}`), attemptId)).toContain('"6"');
  await sc.setOffline(false);
  await expect(s.getByTestId('offline-note')).toHaveCount(0);
  await expect.poll(async () => (await db.query(`select response->>'text' t from public.attempt_answers where attempt_id = $1 and question_id = $2`, [attemptId, Q2])).rows[0]?.t, { timeout: 15_000 }).toBe('6');
  await s.getByRole('button', { name: 'Submit' }).first().click();
  await s.getByRole('button', { name: 'Submit now' }).click();
  await expect(s.getByText('Score 2 / 2')).toBeVisible();

  // The class teacher sees the flags and the timeline, with network issues kept apart.
  const { page: t, ctx: tc } = await asUser(browser, 'schoolteacher@profjero.test');
  await t.goto(`/teach/assessments/${QUIZ}?tab=results`);
  const cell = t.getByTestId('integrity-cell').first();
  await expect(cell).toContainText('2 flags');
  await expect(cell).toContainText(/Network issue, \d+ (s|min) offline/);
  await t.goto(`/teach/attempts/${attemptId}`);
  const tl = t.getByTestId('integrity-timeline');
  await expect(tl).toContainText('Left the quiz');
  await expect(tl).toContainText('Under 3 s — not counted');
  await expect(tl).toContainText('Tried to copy or paste');
  await expect(tl).toContainText('Network issues (never count against the student)');
  await expect(tl).toContainText('Connection lost');
  await t.goto(`/teach/assessments/${QUIZ}?tab=settings`);
  await expect(t.getByText('some flags can be blocked or missed')).toBeVisible();
  await expect(t.getByText('Caution about submitting automatically')).toBeVisible();

  await db.query(`update public.platform_settings set value = 'false' where key = 'features.quiz_integrity'`);
  await db.end();
  await sc.close(); await tc.close();
});

test('1.8d Flag details and penalties: plain-language flags with question numbers, a penalty with a reason, the student sees it, undo', async ({ browser }) => {
  const QUIZ = '00000000-0000-4000-e18e-000000000001';
  const Q1 = '00000000-0000-4000-e18e-000000000011'; const Q2 = '00000000-0000-4000-e18e-000000000012';
  const pg = (await import('pg')).default;
  const db = new pg.Client({ connectionString: process.env.DB_URL ?? 'postgresql://postgres:postgres@127.0.0.1:54322/postgres' });
  await db.connect();
  await db.query(`
    insert into public.question_banks (id, title, owner_id) values ('00000000-0000-4000-e18e-000000000002', 'E2E penalty bank', '00000000-0000-4000-a000-000000000006');
    insert into public.questions (id, bank_id, type, prompt, marks) values ('${Q1}', '00000000-0000-4000-e18e-000000000002', 'short_answer', 'What is 5 + 5?', 2), ('${Q2}', '00000000-0000-4000-e18e-000000000002', 'short_answer', 'What is 7 + 7?', 2);
    insert into public.question_answer_keys (question_id, answer) values ('${Q1}', '{"accepted": ["10"]}'), ('${Q2}', '{"accepted": ["14"]}');
    insert into public.assessments (id, title, class_id, status, max_attempts, duration_minutes, closes_at, results_visibility, created_by, integrity)
      values ('${QUIZ}', 'Penalty quiz (E2E)', '00000000-0000-4000-c000-000000000010', 'published', 2, 20, now() + interval '1 day', 'immediate', '00000000-0000-4000-a000-000000000006', '{"leave_limit": 3}');
    insert into public.assessment_questions (assessment_id, question_id, position) values ('${QUIZ}', '${Q1}', 0), ('${QUIZ}', '${Q2}', 1);
    update public.platform_settings set value = 'true' where key = 'features.quiz_integrity';`);

  // The student, on a phone: answers both, leaves for 45 seconds on question 2, loses the connection briefly.
  const sc = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const s = await sc.newPage();
  const { login } = await import('./helpers');
  await login(s, 'student@profjero.test');
  await s.goto(`/learn/assessments/${QUIZ}`);
  await s.getByRole('button', { name: 'Start assessment' }).click();
  await expect(s).toHaveURL(/\/learn\/assessments\/attempt\//);
  const attemptId = s.url().split('/').pop()!;
  await s.getByPlaceholder('Type your answer').fill('10');
  await s.getByRole('button', { name: 'Next' }).click();
  await s.getByPlaceholder('Type your answer').fill('14');
  const setVisibility = (state: 'hidden' | 'visible') => s.evaluate((st) => {
    Object.defineProperty(document, 'visibilityState', { value: st, configurable: true });
    Object.defineProperty(document, 'hidden', { value: st === 'hidden', configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
  }, state);
  await setVisibility('hidden');
  await s.evaluate((id) => { const k = `pje:left:${id}`; const v = JSON.parse(localStorage.getItem(k)!); v.at -= 45_000; localStorage.setItem(k, JSON.stringify(v)); }, attemptId);
  await setVisibility('visible');
  await s.getByTestId('back-to-quiz').click();
  await sc.setOffline(true);
  await s.getByRole('button', { name: 'Previous' }).click();
  await expect(s.getByTestId('offline-note')).toBeVisible();
  await s.waitForTimeout(2000);
  await sc.setOffline(false);
  await expect(s.getByTestId('offline-note')).toHaveCount(0);
  await s.getByRole('button', { name: 'Submit' }).first().click();
  await s.getByRole('button', { name: 'Submit now' }).click();
  await expect(s.getByText('Score 4 / 4')).toBeVisible();
  await expect.poll(async () => (await db.query(`select count(*)::int n from public.attempt_events where attempt_id = $1 and type = 'offline'`, [attemptId])).rows[0].n, { timeout: 15_000 }).toBe(1);

  // The teacher opens the flag details from Results.
  const { page: t, ctx: tc } = await asUser(browser, 'schoolteacher@profjero.test');
  await t.goto(`/teach/assessments/${QUIZ}?tab=results`);
  await t.getByTestId('open-flags').first().click();
  const d = t.getByTestId('flag-details');
  await expect(d).toContainText(/Left the quiz at \d{1,2}:\d{2}.* for 45 seconds, on question 2/);
  await expect(t.getByTestId('flag-totals')).toContainText('1flag');
  await expect(t.getByTestId('flag-network')).toContainText('Network issues — not the student’s fault');
  await expect(t.getByTestId('flag-network')).toContainText(/Connection lost at/);

  // Penalty: deduct 1 mark for the flagged leave, with a reason.
  await t.getByTestId('give-penalty').click();
  await expect(t.getByTestId('penalty-submit')).toBeDisabled();
  await d.getByRole('checkbox', { name: /Left the quiz at/ }).check();
  await t.getByTestId('penalty-marks').fill('1');
  await t.getByTestId('penalty-reason').fill('Left the quiz for 45 seconds during question 2');
  await t.getByTestId('penalty-submit').click();
  await expect(t.getByTestId('penalty-list')).toContainText('1 mark deducted');
  await expect(t.getByTestId('flag-score')).toContainText('3/4');
  await expect(t.getByTestId('flag-score')).toContainText('marked 4/4 before penalties');

  // The student sees the penalty and the reason beside the score, and in the attempts list.
  await s.goto(`/learn/assessments/attempt/${attemptId}`);
  await expect(s.getByText('Score 3 / 4')).toBeVisible();
  await expect(s.getByTestId('raw-score')).toContainText('Marked 4 / 4 before the penalty');
  await expect(s.getByTestId('penalty-note').first()).toContainText('1 mark deducted — Left the quiz for 45 seconds during question 2');
  await s.goto(`/learn/assessments/${QUIZ}`);
  await expect(s.getByTestId('penalty-note')).toContainText('1 mark deducted');

  // Undo needs a reason; the score goes back.
  await t.getByTestId('undo-penalty').click();
  await expect(t.getByTestId('undo-submit')).toBeDisabled();
  await t.getByTestId('undo-reason').fill('Spoke with Kofi: a phone call came in');
  await t.getByTestId('undo-submit').click();
  await expect(t.getByTestId('penalty-list')).toContainText('Undone by');
  await expect(t.getByTestId('flag-score')).toContainText('4/4');
  const { rows: [n] } = await db.query(`select count(*) filter (where type = 'penalty')::int a, count(*) filter (where type = 'penalty_undone')::int u
    from public.notifications where user_id = '00000000-0000-4000-a000-000000000007' and data ->> 'attempt_id' = $1`, [attemptId]);
  expect(n).toEqual({ a: 1, u: 1 });

  await db.query(`update public.platform_settings set value = 'false' where key = 'features.quiz_integrity'`);
  await db.end();
  await sc.close(); await tc.close();
});

test('1.9a Paging: admin lists show 25 a page with the range, the page is kept in the address, and Back works', async ({ browser }) => {
  const pg = (await import('pg')).default;
  const db = new pg.Client({ connectionString: process.env.DB_URL ?? 'postgresql://postgres:postgres@127.0.0.1:54322/postgres' });
  await db.connect();
  await db.query(`insert into public.contact_messages (name, email, topic, message, created_at)
    select 'Paging visitor ' || g, 'visitor' || g || '@example.com', 'general', 'Paging test message number ' || g, now() - (g || ' minutes')::interval from generate_series(1, 60) g`);
  const total = Number((await db.query(`select count(*) from public.contact_messages`)).rows[0].count);
  await db.end();

  const { page: o, ctx } = await asUser(browser, 'owner@profjero.test');
  await o.setViewportSize({ width: 390, height: 844 });
  await o.goto('/admin/inbox');
  await expect(o.getByTestId('pager-status')).toHaveText(`1–25 of ${total}`);
  await expect(o.getByText('Paging visitor 1', { exact: true })).toBeVisible();
  await expect(o.getByRole('button', { name: 'Previous' })).toBeDisabled();
  await o.getByRole('button', { name: 'Next' }).click();
  await expect(o).toHaveURL(/[?&]page=2/);
  await expect(o.getByTestId('pager-status')).toHaveText(`26–50 of ${total}`);
  await expect(o.getByText('Paging visitor 26', { exact: true })).toBeVisible();
  await expect(o.getByText('Paging visitor 1', { exact: true })).toHaveCount(0);
  // A reload keeps the page; Back returns to the first page.
  await o.reload();
  await expect(o.getByTestId('pager-status')).toHaveText(`26–50 of ${total}`);
  await o.goBack();
  await expect(o.getByTestId('pager-status')).toHaveText(`1–25 of ${total}`);
  // No sideways scrolling on a phone.
  expect(await o.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
  // A short list shows no pager at all.
  await o.goto('/admin/teachers');
  await expect(o.getByTestId('pager')).toHaveCount(0);
  await ctx.close();
});

test('1.9b Paging: quiz Results 25 students a page, ticks kept across pages, name search, CSV still has everyone', async ({ browser }) => {
  const QUIZ = '00000000-0000-4000-e19b-000000000101'; const CLASS = '00000000-0000-4000-c000-000000000010';
  const pg = (await import('pg')).default;
  const db = new pg.Client({ connectionString: process.env.DB_URL ?? 'postgresql://postgres:postgres@127.0.0.1:54322/postgres' });
  await db.connect();
  // 30 extra students in the class (fixture users: they never log in).
  await db.query(`
    insert into auth.users (instance_id, id, aud, role, email, raw_user_meta_data, created_at, updated_at)
      select '00000000-0000-0000-0000-000000000000', ('00000000-0000-4000-f19b-' || lpad(g::text, 12, '0'))::uuid, 'authenticated', 'authenticated',
        'paging' || g || '@profjero.test', jsonb_build_object('full_name', 'Paging Student ' || lpad(g::text, 2, '0')), now(), now()
      from generate_series(1, 30) g;
    insert into public.school_memberships (school_id, user_id, role, status)
      select '00000000-0000-4000-b000-000000000001', ('00000000-0000-4000-f19b-' || lpad(g::text, 12, '0'))::uuid, 'student', 'active' from generate_series(1, 30) g;
    insert into public.class_enrolments (class_id, user_id)
      select '${CLASS}', ('00000000-0000-4000-f19b-' || lpad(g::text, 12, '0'))::uuid from generate_series(1, 30) g;
    insert into public.assessments (id, title, class_id, status, max_attempts, closes_at, results_visibility, created_by)
      values ('${QUIZ}', 'Paging quiz (E2E)', '${CLASS}', 'published', 1, now() + interval '1 day', 'immediate', '00000000-0000-4000-a000-000000000006');
    insert into public.assessment_attempts (assessment_id, user_id, attempt_no, status, started_at, submitted_at)
      select '${QUIZ}', ('00000000-0000-4000-f19b-' || lpad(g::text, 12, '0'))::uuid, 1, 'submitted', now() - interval '2 hours', now() - (g || ' minutes')::interval
      from generate_series(1, 30) g;
    update public.platform_settings set value = 'true' where key = 'features.extra_attempts';`);
  const total = Number((await db.query(`select count(*) from public.class_enrolments where class_id = $1 and status = 'active'`, [CLASS])).rows[0].count);

  const { page: t, ctx } = await asUser(browser, 'schoolteacher@profjero.test');
  await t.setViewportSize({ width: 390, height: 844 });
  await t.goto(`/teach/assessments/${QUIZ}?tab=results`);
  const status = t.getByTestId('pager-status');
  await expect(status).toHaveText(`1–25 of ${total}`);
  // Tick one student on page 1 and one on page 2; both stay ticked.
  await t.getByLabel('Select Paging Student 01').locator('visible=true').check();
  await t.getByRole('button', { name: 'Next' }).click();
  await expect(status).toHaveText(`26–${total} of ${total}`);
  await t.getByLabel('Select Paging Student 30').locator('visible=true').check();
  await expect(t.getByTestId('grant-picked')).toHaveText('Give another attempt (2)');
  await t.getByRole('button', { name: 'Previous' }).click();
  await expect(t.getByLabel('Select Paging Student 01').locator('visible=true')).toBeChecked();
  // The name search jumps to a student and keeps the ticks.
  await t.getByLabel('Find a student').fill('student 17');
  await expect(t.getByText('Paging Student 17').locator('visible=true').first()).toBeVisible();
  await expect(t.getByText('Paging Student 01')).toHaveCount(0);
  await expect(t.getByTestId('pager')).toHaveCount(0);
  await expect(t.getByTestId('grant-picked')).toHaveText('Give another attempt (2)');
  // Both ticked students reach the grant dialog.
  await t.getByTestId('grant-picked').click();
  await expect(t.getByRole('dialog')).toContainText('For 2 selected students');
  await t.keyboard.press('Escape');
  // CSV export still fetches every attempt, not just the page or the search.
  const [csv] = await Promise.all([t.waitForEvent('download'), t.getByRole('button', { name: 'Export CSV' }).click()]);
  expect(csv.suggestedFilename()).toContain('Paging quiz (E2E)');
  const lines = (await (await import('node:fs/promises')).readFile(await csv.path(), 'utf8')).trim().split(/\r?\n/);
  expect(lines.length).toBe(31); // header + all 30 attempts, although only 1 student matched the search
  expect(await t.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);

  // The Students page pages on the server and searches there too.
  await t.goto('/teach/students');
  await expect(status).toHaveText(new RegExp(`^1–25 of \\d+$`));
  await t.getByLabel('Search students').fill('Paging Student 2');
  await expect(t.getByTestId('pager')).toHaveCount(0); // 11 matches fit on one page
  await expect(t.getByText('Paging Student 29').locator('visible=true').first()).toBeVisible();
  await expect(t.getByText('Paging Student 01')).toHaveCount(0);
  await ctx.close();

  await db.query(`update public.platform_settings set value = 'false' where key = 'features.extra_attempts'`);
  await db.end();
});

test('1.9c Whole-class forms on a phone: find a student, mark or score them, back to the search; Save stays in reach; school Students paged', async ({ browser }) => {
  const CLASS = '00000000-0000-4000-c000-000000000010'; const SHEET = '00000000-0000-4000-e19c-000000000001';
  const pg = (await import('pg')).default;
  const db = new pg.Client({ connectionString: process.env.DB_URL ?? 'postgresql://postgres:postgres@127.0.0.1:54322/postgres' });
  await db.connect();
  // 40 extra students in the class (fixture users: they never log in).
  await db.query(`
    insert into auth.users (instance_id, id, aud, role, email, raw_user_meta_data, created_at, updated_at)
      select '00000000-0000-0000-0000-000000000000', ('00000000-0000-4000-f19c-' || lpad(g::text, 12, '0'))::uuid, 'authenticated', 'authenticated',
        'register' || g || '@profjero.test', jsonb_build_object('full_name', 'Register Pupil ' || lpad(g::text, 2, '0')), now(), now()
      from generate_series(1, 40) g;
    insert into public.school_memberships (school_id, user_id, role, status)
      select '00000000-0000-4000-b000-000000000001', ('00000000-0000-4000-f19c-' || lpad(g::text, 12, '0'))::uuid, 'student', 'active' from generate_series(1, 40) g;
    insert into public.class_enrolments (class_id, user_id)
      select '${CLASS}', ('00000000-0000-4000-f19c-' || lpad(g::text, 12, '0'))::uuid from generate_series(1, 40) g;
    insert into public.score_sheets (id, class_id, title, max_score, created_by) values ('${SHEET}', '${CLASS}', 'Register test (E2E)', 20, '00000000-0000-4000-a000-000000000006');`);

  const { page: t, ctx } = await asUser(browser, 'schoolteacher@profjero.test');
  await t.setViewportSize({ width: 390, height: 844 });
  const inView = async (testId: string) => t.getByTestId(testId).evaluate((el) => { const r = el.getBoundingClientRect(); return r.top >= 0 && r.bottom <= window.innerHeight; });

  // Roll call: search, mark, and the search box is empty and focused for the next name.
  await t.goto(`/teach/classes/${CLASS}?tab=roll`);
  const find = t.getByLabel('Find a student');
  await find.fill('pupil 27');
  await t.getByRole('radiogroup', { name: 'Attendance for Register Pupil 27' }).getByRole('radio', { name: 'Late' }).click();
  await expect(find).toHaveValue('');
  await expect(find).toBeFocused();
  await expect(t.getByTestId('register-status')).toContainText('1 of');
  await expect(t.getByTestId('register-status')).toContainText('1 not saved yet');
  // Scrolled to the bottom of a long class, the Save bar is on screen, above the bottom navigation, and the search too.
  await t.getByText('Register Pupil 20', { exact: true }).scrollIntoViewIfNeeded();
  expect(await inView('sticky-actions')).toBe(true);
  expect(await inView('sticky-toolbar')).toBe(true);
  const bar = await t.getByTestId('sticky-actions').boundingBox();
  const nav = await t.getByRole('navigation', { name: 'Quick navigation' }).boundingBox();
  expect(bar!.y + bar!.height).toBeLessThanOrEqual(nav!.y);
  await t.getByRole('button', { name: 'Save register' }).click();
  await expect(t.getByTestId('register-status')).toContainText('saved');
  await expect(t.getByRole('button', { name: 'Save register' })).toBeDisabled();

  // Score entry: type a name, Enter, type the score, Enter — back at an empty search box; the status bar counts it.
  await t.goto(`/teach/classes/${CLASS}?tab=scores&sheet=${SHEET}`);
  const findScore = t.getByLabel('Find a student');
  await findScore.fill('pupil 33');
  await findScore.press('Enter');
  await expect(t.getByLabel('Score for Register Pupil 33')).toBeFocused();
  await t.keyboard.type('17');
  await t.keyboard.press('Enter');
  await expect(findScore).toHaveValue('');
  await expect(findScore).toBeFocused();
  await expect(t.getByTestId('scores-status')).toContainText('1 of');
  await expect(t.getByTestId('scores-status')).toContainText('all saved');
  await t.getByText('Register Pupil 25', { exact: true }).scrollIntoViewIfNeeded();
  expect(await inView('sticky-actions')).toBe(true);
  expect(Number((await db.query(`select score from public.score_entries where sheet_id = $1`, [SHEET])).rows[0].score)).toBe(17);
  expect(await t.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
  await ctx.close();

  // School Students page: 25 a page, searched on the server.
  const { page: a, ctx: actx } = await asUser(browser, 'schooladmin@profjero.test');
  await a.setViewportSize({ width: 390, height: 844 });
  await a.goto('/school/00000000-0000-4000-b000-000000000001/students');
  await expect(a.getByTestId('pager-status')).toHaveText(/^1–25 of \d+$/);
  await a.getByRole('button', { name: 'Next' }).click();
  await expect(a.getByTestId('pager-status')).toHaveText(/^26–\d+ of \d+$/);
  await a.getByRole('textbox', { name: 'Search', exact: true }).fill('register12@');
  await expect(a.getByText('Register Pupil 12').locator('visible=true').first()).toBeVisible();
  await expect(a.getByTestId('pager')).toHaveCount(0);
  await actx.close();
  await db.end();
});

test('1.9d Learner lists on a phone: 25 assignments a page, the page kept in the address, Back works', async ({ browser }) => {
  const CLASS = '00000000-0000-4000-c000-000000000010';
  const pg = (await import('pg')).default;
  const db = new pg.Client({ connectionString: process.env.DB_URL ?? 'postgresql://postgres:postgres@127.0.0.1:54322/postgres' });
  await db.connect();
  await db.query(`
    insert into public.assignments (title, class_id, due_at, status, created_by)
      select 'Homework ' || lpad(g::text, 2, '0'), '${CLASS}', now() + (g || ' days')::interval, 'published', '00000000-0000-4000-a000-000000000006'
      from generate_series(1, 30) g;`);
  const { page: s, ctx } = await asUser(browser, 'student@profjero.test');
  await s.setViewportSize({ width: 390, height: 844 });
  await s.goto('/learn/assignments');
  await expect(s.getByTestId('pager-status')).toContainText('1–25 of 3');
  await s.getByTestId('pager').getByRole('button', { name: /next/i }).click();
  await expect(s).toHaveURL(/[?&]page=2/);
  await expect(s.getByTestId('pager-status')).toContainText('26–');
  await s.goBack();
  await expect(s.getByTestId('pager-status')).toContainText('1–25');
  expect(await s.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
  await ctx.close();
  await db.query(`delete from public.assignments where title like 'Homework __' and class_id = '${CLASS}'`);
  await db.end();
});

test('Marking: Results filtered to "Needs marking", answers to mark shown first, then on to the next student', async ({ browser }) => {
  const QUIZ = '00000000-0000-4000-e1a1-000000000001'; const BANK = '00000000-0000-4000-e1a1-000000000002';
  const Q1 = '00000000-0000-4000-e1a1-000000000011'; const Q2 = '00000000-0000-4000-e1a1-000000000012'; const Q3 = '00000000-0000-4000-e1a1-000000000013';
  const EFUA = '00000000-0000-4000-a000-000000000004'; const KOFI = '00000000-0000-4000-a000-000000000007';
  const A_EFUA = '00000000-0000-4000-e1a1-0000000000e1'; const A_KOFI = '00000000-0000-4000-e1a1-0000000000e2';
  const pg = (await import('pg')).default;
  const db = new pg.Client({ connectionString: process.env.DB_URL ?? 'postgresql://postgres:postgres@127.0.0.1:54322/postgres' });
  await db.connect();
  await db.query(`
    set session_replication_role = replica; -- fixture rows only
    insert into public.class_enrolments (class_id, user_id) values ('00000000-0000-4000-c000-000000000010', '${EFUA}') on conflict do nothing;
    insert into public.question_banks (id, title, owner_id) values ('${BANK}', 'Marking bank', '00000000-0000-4000-a000-000000000006');
    insert into public.questions (id, bank_id, type, prompt) values ('${Q1}', '${BANK}', 'short_answer', 'What is 2 + 2?'),
      ('${Q2}', '${BANK}', 'essay', 'Explain what a CPU does.'), ('${Q3}', '${BANK}', 'essay', 'Explain what RAM is for.');
    insert into public.question_answer_keys (question_id, answer) values ('${Q1}', '{"accepted": ["4"]}');
    insert into public.assessments (id, title, class_id, status, max_attempts, closes_at, results_visibility, created_by)
      values ('${QUIZ}', 'Marking quiz (E2E)', '00000000-0000-4000-c000-000000000010', 'published', 1, now() + interval '1 day', 'manual', '00000000-0000-4000-a000-000000000006');
    insert into public.assessment_questions (assessment_id, question_id, position) values ('${QUIZ}', '${Q1}', 0), ('${QUIZ}', '${Q2}', 1), ('${QUIZ}', '${Q3}', 2);
    insert into public.assessment_attempts (id, assessment_id, user_id, attempt_no, status, question_order, started_at, submitted_at) values
      ('${A_EFUA}', '${QUIZ}', '${EFUA}', 1, 'submitted', array['${Q1}', '${Q2}', '${Q3}']::uuid[], now() - interval '5 hours', now() - interval '4 hours'),
      ('${A_KOFI}', '${QUIZ}', '${KOFI}', 1, 'submitted', array['${Q1}', '${Q2}', '${Q3}']::uuid[], now() - interval '2 hours', now() - interval '1 hour');
    insert into public.attempt_answers (attempt_id, question_id, response, is_correct, awarded_marks, needs_manual)
      select a, q, r, c, m, n from (values
        ('${A_EFUA}'::uuid, '${Q1}'::uuid, '{"text":"4"}'::jsonb, true, 1, false), ('${A_EFUA}', '${Q2}', '{"text":"It runs instructions."}', null, null, true), ('${A_EFUA}', '${Q3}', '{"text":"Short-term memory."}', null, null, true),
        ('${A_KOFI}', '${Q1}', '{"text":"4"}', true, 1, false), ('${A_KOFI}', '${Q2}', '{"text":"The brain."}', null, null, true), ('${A_KOFI}', '${Q3}', '{"text":"Memory."}', null, null, true)) v(a, q, r, c, m, n);
    insert into public.assessment_results (attempt_id, assessment_id, user_id, score, max_score, percentage, passed, pending_manual) values
      ('${A_EFUA}', '${QUIZ}', '${EFUA}', 1, 3, 33.33, false, true), ('${A_KOFI}', '${QUIZ}', '${KOFI}', 1, 3, 33.33, false, true);
    set session_replication_role = origin;`);
  const efua = (await db.query(`select private.display_name($1) n`, [EFUA])).rows[0].n as string;

  const { page: t, ctx } = await asUser(browser, 'schoolteacher@profjero.test');
  await t.setViewportSize({ width: 390, height: 844 });
  await t.goto(`/teach/assessments/${QUIZ}?tab=results`);
  await t.getByRole('combobox', { name: 'Show' }).selectOption('marking');
  await expect(t).toHaveURL(/[?&]show=marking/);
  // Efua has waited longest, so she is first.
  const mark = t.getByRole('link', { name: 'Mark' }).locator('visible=true');
  await expect(mark).toHaveCount(2);
  await mark.first().click();
  await expect(t).toHaveURL(new RegExp(`/teach/attempts/${A_EFUA}`));
  await expect(t.getByText(efua).first()).toBeVisible();
  await expect(t.getByTestId('to-mark-heading')).toHaveText('To mark (2)');
  await expect(t.getByTestId('marking-bar')).toContainText('2 answers to mark');
  // The answers to mark come first, with their numbers from the paper.
  await expect(t.getByText(/^Question \d+ ·/).first()).toContainText('Question 2');
  await t.getByLabel(/Marks \(max/).first().fill('1');
  await t.getByRole('button', { name: 'Save mark' }).first().click();
  await expect(t.getByTestId('to-mark-heading')).toHaveText('To mark (1)');
  await expect(t.getByText(/^Question \d+ ·/).first()).toContainText('Question 3');
  await t.getByLabel(/Marks \(max/).first().fill('1');
  await t.getByRole('button', { name: 'Save mark' }).first().click();
  await expect(t.getByTestId('marking-bar')).toContainText('Every answer on this attempt is marked');
  await expect(t.getByTestId('to-mark-heading')).toHaveCount(0);
  await t.getByRole('button', { name: 'Next student to mark' }).click();
  await expect(t).toHaveURL(new RegExp(`/teach/attempts/${A_KOFI}`));
  await expect(t.getByTestId('to-mark-heading')).toHaveText('To mark (2)');
  expect(await t.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
  // Back to Results inside the app (no reload): Efua shows as marked at once and is no longer at the top.
  await t.getByRole('link', { name: 'Results' }).first().click();
  await expect(t).toHaveURL(new RegExp(`/teach/assessments/${QUIZ}\\?tab=results`));
  await expect(t.getByText('1 need marking')).toBeVisible();
  const markNow = t.getByRole('link', { name: 'Mark' }).locator('visible=true');
  await expect(markNow).toHaveCount(1);
  const firstRow = t.locator('tbody tr, ul.divide-y > li').locator('visible=true').first();
  await expect(firstRow).not.toContainText(efua);
  await t.getByRole('combobox', { name: 'Show' }).selectOption('marking');
  await expect(markNow).toHaveCount(1);
  await expect(t.getByText(efua)).toHaveCount(0);
  // Efua's own row now offers Review, not Mark (other tests may add students, so find her by name).
  await t.getByRole('combobox', { name: 'Show' }).selectOption('');
  await t.getByRole('textbox', { name: 'Find a student' }).fill(efua);
  const efuaRow = t.locator('tbody tr, ul.divide-y > li').locator('visible=true').filter({ hasText: efua });
  await expect(efuaRow).toHaveCount(1);
  await expect(efuaRow.getByRole('link', { name: 'Review' })).toBeVisible();
  await expect(efuaRow.getByRole('link', { name: 'Mark' })).toHaveCount(0);
  await ctx.close();
  await db.end();
});

test('Marking assignments: "To mark" filter, then Save & next to mark opens the next submission', async ({ browser }) => {
  const TASK = '00000000-0000-4000-e1a2-000000000001';
  const EFUA = '00000000-0000-4000-a000-000000000004'; const KOFI = '00000000-0000-4000-a000-000000000007';
  const pg = (await import('pg')).default;
  const db = new pg.Client({ connectionString: process.env.DB_URL ?? 'postgresql://postgres:postgres@127.0.0.1:54322/postgres' });
  await db.connect();
  await db.query(`
    set session_replication_role = replica; -- fixture rows only
    insert into public.class_enrolments (class_id, user_id) values ('00000000-0000-4000-c000-000000000010', '${EFUA}') on conflict do nothing;
    insert into public.assignments (id, title, class_id, status, max_marks, created_by) values ('${TASK}', 'Marking task (E2E)', '00000000-0000-4000-c000-000000000010', 'published', 10, '00000000-0000-4000-a000-000000000006');
    insert into public.assignment_submissions (assignment_id, user_id, status, text_response, submitted_at) values
      ('${TASK}', '${EFUA}', 'submitted', 'Efua essay', now() - interval '4 hours'), ('${TASK}', '${KOFI}', 'submitted', 'Kofi essay', now() - interval '1 hour');
    set session_replication_role = origin;`);
  const [efua, kofi] = (await db.query(`select private.display_name($1) a, private.display_name($2) b`, [EFUA, KOFI])).rows.map((r) => [r.a as string, r.b as string])[0];
  const { page: t, ctx } = await asUser(browser, 'schoolteacher@profjero.test');
  await t.setViewportSize({ width: 390, height: 844 });
  await t.goto(`/teach/assignments/${TASK}`);
  await t.getByRole('combobox', { name: 'Show' }).selectOption('to_mark');
  await expect(t).toHaveURL(/[?&]show=to_mark/);
  await t.getByRole('button', { name: 'Mark' }).locator('visible=true').first().click();
  const dialog = t.getByRole('dialog');
  await expect(dialog).toContainText(efua);
  await expect(dialog).toContainText('Efua essay');
  await dialog.getByLabel(/Score \(out of/).fill('7');
  await dialog.getByRole('button', { name: 'Save & next to mark' }).click();
  await expect(dialog).toContainText(kofi);
  await expect(dialog).toContainText('Kofi essay');
  await expect(dialog.getByLabel(/Score \(out of/)).toHaveValue('');
  await ctx.close();
  expect(Number((await db.query(`select g.score from public.submission_grades g join public.assignment_submissions s on s.id = g.submission_id where s.assignment_id = $1 and s.user_id = $2`, [TASK, EFUA])).rows[0].score)).toBe(7);
  await db.end();
});

test('1.6 Teacher tools: import an Excel (Windows, semicolon) CSV with a mistake, fix it, import; duplicate a quiz to two classes', async ({ browser }) => {
  const BANK = '00000000-0000-4000-e161-000000000001'; const QUIZ = '00000000-0000-4000-e161-000000000002'; const CLASS2 = '00000000-0000-4000-e161-000000000003';
  const Q = '00000000-0000-4000-e161-000000000011';
  const pg = (await import('pg')).default;
  const db = new pg.Client({ connectionString: process.env.DB_URL ?? 'postgresql://postgres:postgres@127.0.0.1:54322/postgres' });
  await db.connect();
  await db.query(`
    set session_replication_role = replica; -- fixture rows only
    update public.platform_settings set value = 'true'::jsonb where key = 'features.teacher_tools';
    insert into public.question_banks (id, title, owner_id) values ('${BANK}', 'Import bank (E2E)', '00000000-0000-4000-a000-000000000006');
    insert into public.questions (id, bank_id, type, prompt) values ('${Q}', '${BANK}', 'essay', 'Existing question');
    insert into public.school_classes (id, school_id, academic_year_id, name, stream, level) values ('${CLASS2}', '00000000-0000-4000-b000-000000000001', '00000000-0000-4000-c000-000000000001', 'SHS 2 Arts', 'B', 'SHS 2');
    insert into public.class_teachers (class_id, user_id, is_class_teacher, subject) values ('${CLASS2}', '00000000-0000-4000-a000-000000000006', true, 'Computing');
    insert into public.assessments (id, title, class_id, status, closes_at, created_by) values ('${QUIZ}', 'Hardware quiz (E2E)', '00000000-0000-4000-c000-000000000010', 'published', now() + interval '2 days', '00000000-0000-4000-a000-000000000006');
    insert into public.assessment_questions (assessment_id, question_id, position) values ('${QUIZ}', '${Q}', 0);
    set session_replication_role = origin;`);
  // What Excel on Windows writes for "CSV (Comma delimited)" where the list separator is ";": Windows-1252 bytes.
  const cp1252 = (s: string) => Buffer.from([...s].map((c) => ({ '’': 0x92, '“': 0x93, '”': 0x94, '–': 0x96, '£': 0xa3, '°': 0xb0 } as Record<string, number>)[c] ?? c.charCodeAt(0)));
  const header = 'type;question;option_a;option_b;option_c;correct;marks\r\n';
  const good = 'Multiple choice;"Which is faster, RAM or an SSD?";RAM;SSD;;A;1\r\nShort answer;“What’s 100 °C – in °F?”;;;;212;2\r\n';
  const wrong = header + good + 'Multiple choice;Price of a mouse?;£5;£10;;E;1\r\n';
  const fixed = header + good + 'Multiple choice;Price of a mouse?;£5;£10;;B;1\r\n';

  const { page: t, ctx } = await asUser(browser, 'schoolteacher@profjero.test');
  await t.setViewportSize({ width: 390, height: 844 });
  await t.goto(`/teach/banks/${BANK}`);
  await t.getByRole('button', { name: 'Import from CSV' }).click();
  const dlg = t.getByRole('dialog');
  const [download] = await Promise.all([t.waitForEvent('download'), dlg.getByRole('button', { name: 'Download template' }).click()]);
  expect(download.suggestedFilename()).toBe('questions-template.csv');
  await dlg.getByTestId('csv-input').setInputFiles({ name: 'questions.csv', mimeType: 'text/csv', buffer: cp1252(wrong) });
  await expect(dlg.getByTestId('import-preview')).toContainText('semicolon separated · Windows-1252');
  await expect(dlg.getByTestId('row-bad')).toHaveCount(1);
  await expect(dlg.getByTestId('row-bad')).toContainText('there is no option E');
  await expect(dlg.getByTestId('import-run')).toBeDisabled();
  await dlg.getByTestId('csv-input').setInputFiles({ name: 'questions.csv', mimeType: 'text/csv', buffer: cp1252(fixed) });
  await expect(dlg.getByTestId('row-ok')).toHaveCount(3);
  await expect(dlg).toContainText('“What’s 100 °C – in °F?”');
  await dlg.getByTestId('import-run').click();
  await expect(dlg).toHaveCount(0);
  await expect(t.getByText('Which is faster, RAM or an SSD?').locator('visible=true')).toBeVisible();
  expect((await db.query(`select prompt from public.questions where bank_id = $1 and type = 'short_answer'`, [BANK])).rows[0].prompt).toBe('“What’s 100 °C – in °F?”');

  // Duplicate to the same class (a resit) and another class: two drafts with no dates.
  await t.goto('/teach/assessments');
  await t.getByRole('button', { name: 'Duplicate Hardware quiz (E2E)' }).locator('visible=true').click();
  const dup = t.getByRole('dialog');
  await expect(dup).toContainText('for a resit or make-up');
  await dup.getByLabel('Title of the copy').fill('Hardware quiz — resit');
  await dup.getByRole('checkbox').nth(0).check();
  await dup.getByText(/SHS 2 Arts/).click();
  await dup.getByTestId('duplicate-run').click();
  await expect(dup.getByTestId('duplicate-done')).toContainText('Copied to 2 places');
  const copies = (await db.query(`select class_id, status, closes_at from public.assessments where title = 'Hardware quiz — resit' order by class_id`)).rows;
  expect(copies.map((c) => [c.class_id, c.status, c.closes_at])).toEqual([['00000000-0000-4000-c000-000000000010', 'draft', null], [CLASS2, 'draft', null]]);
  expect(await t.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
  await ctx.close();
  await db.query(`update public.platform_settings set value = 'false'::jsonb where key = 'features.teacher_tools'`);
  await db.end();
});

test('1.8b One question at a time: no going back, blank-answer check, right/wrong, offline wait added to the timer, teacher timeline', async ({ browser }) => {
  const QUIZ = '00000000-0000-4000-e182-000000000001'; const BANK = '00000000-0000-4000-e182-000000000002';
  const Q = [1, 2, 3].map((n) => `00000000-0000-4000-e182-00000000001${n}`);
  const R = [1, 2, 3].map((n) => `00000000-0000-4000-e182-00000000002${n}`);
  const W = [1, 2, 3].map((n) => `00000000-0000-4000-e182-00000000003${n}`);
  const pg = (await import('pg')).default;
  const db = new pg.Client({ connectionString: process.env.DB_URL ?? 'postgresql://postgres:postgres@127.0.0.1:54322/postgres' });
  await db.connect();
  await db.query(`insert into public.question_banks (id, title, owner_id) values ('${BANK}', 'E2E one at a time', '00000000-0000-4000-a000-000000000006')`);
  for (let k = 0; k < 3; k++) {
    await db.query(`insert into public.questions (id, bank_id, type, prompt, marks, explanation) values ($1, $2, 'multiple_choice', $3, 1, $4)`, [Q[k], BANK, `Capital question ${k + 1}`, `Explanation ${k + 1}`]);
    await db.query(`insert into public.question_options (id, question_id, label, position) values ($1, $2, $3, 0), ($4, $2, $5, 1)`, [R[k], Q[k], `Right ${k + 1}`, W[k], `Wrong ${k + 1}`]);
    await db.query(`insert into public.question_answer_keys (question_id, answer) values ($1, $2)`, [Q[k], { correct: [R[k]] }]);
  }
  await db.query(`insert into public.assessments (id, title, class_id, status, max_attempts, duration_minutes, closes_at, results_visibility, show_correct_answers, created_by, integrity)
    values ($1, 'One at a time (E2E)', '00000000-0000-4000-c000-000000000010', 'published', 1, 20, now() + interval '1 day', 'immediate', true, '00000000-0000-4000-a000-000000000006',
      '{"delivery": "one_at_a_time", "instant_feedback": true}')`, [QUIZ]);
  for (let k = 0; k < 3; k++) await db.query(`insert into public.assessment_questions (assessment_id, question_id, position) values ($1, $2, $3)`, [QUIZ, Q[k], k]);
  await db.query(`update public.platform_settings set value = 'true' where key = 'features.quiz_integrity'`);

  const sc = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const s = await sc.newPage();
  const { login } = await import('./helpers');
  await login(s, 'student@profjero.test');
  await s.goto(`/learn/assessments/${QUIZ}`);
  await expect(s.getByText('Questions come one at a time and you can’t go back')).toBeVisible();
  await s.getByRole('button', { name: 'Start assessment' }).click();
  await expect(s).toHaveURL(/\/learn\/assessments\/attempt\//);
  const attemptId = s.url().split('/').pop()!;
  await expect(s.getByTestId('question-of')).toContainText('Question 1 of 3');
  await expect(s.getByText('Capital question 2')).toHaveCount(0);
  await expect(s.getByRole('button', { name: 'Previous' })).toHaveCount(0);

  // An empty answer asks first.
  await s.getByTestId('submit-answer').click();
  await expect(s.getByText('Leave this question blank?')).toBeVisible();
  await expect(s.getByText('You can’t come back to it.')).toBeVisible();
  await s.getByRole('button', { name: 'Cancel' }).click();
  // A wrong answer: right/wrong, the correct answer (show correct answers is on) and the explanation.
  await s.getByText('Wrong 1').click();
  await s.getByTestId('submit-answer').click();
  const fb = s.getByTestId('instant-feedback');
  await expect(fb).toContainText('Not quite');
  await expect(fb).toContainText('Correct answer: Right 1');
  await expect(fb).toContainText('Explanation 1');
  await fb.getByRole('button', { name: 'Next question' }).click();
  await expect(s.getByTestId('question-of')).toContainText('Question 2 of 3');

  // The connection drops while sending: kept on the phone, then sent; the wait goes back on the timer.
  await s.getByText('Right 2').click();
  await sc.setOffline(true);
  await s.getByTestId('submit-answer').click();
  await expect(s.getByText('Saved on this phone — sending when you’re back online')).toBeVisible();
  expect(await s.evaluate((id) => localStorage.getItem(`pje:attempt-answer:${id}`), attemptId)).toContain(R[1]);
  await s.waitForTimeout(6500);
  await sc.setOffline(false);
  await expect(fb).toContainText('Correct');
  await expect(s.getByText(/was added to your timer for the time you waited offline/)).toBeVisible();
  await fb.getByRole('button', { name: 'Next question' }).click();

  // Reload: still on question 3, earlier questions are not offered again.
  await s.reload();
  await expect(s.getByTestId('question-of')).toContainText('Question 3 of 3');
  await expect(s.getByText('Capital question 1')).toHaveCount(0);
  await s.getByTestId('submit-answer').click();
  await s.getByRole('button', { name: 'Leave it blank' }).click();
  await expect(fb).toContainText('Not quite');
  await fb.getByRole('button', { name: 'Finish' }).click();
  await expect(s.getByTestId('hand-in')).toContainText('You’ve answered all 3 questions.');
  await s.getByRole('button', { name: 'Hand in' }).click();
  await s.getByRole('button', { name: 'Submit now' }).click();
  await expect(s.getByText('Score 1 / 3')).toBeVisible();

  // The teacher sees the wait as a network issue, never a flag.
  const { page: t, ctx: tc } = await asUser(browser, 'schoolteacher@profjero.test');
  await t.goto(`/teach/attempts/${attemptId}`);
  const tl = t.getByTestId('integrity-timeline');
  await expect(tl).toContainText('Network issues (never count against the student)');
  await expect(tl).toContainText(/Waiting for the next question · \d+ s added to the timer/);
  await t.goto(`/teach/assessments/${QUIZ}?tab=settings`);
  await expect(t.getByTestId('delivery-settings')).toContainText('One question at a time');
  await expect(t.getByLabel('Show right/wrong after each question')).toBeChecked();

  await db.query(`update public.platform_settings set value = 'false' where key = 'features.quiz_integrity'`);
  await db.end();
  await sc.close(); await tc.close();
});

test('1.8e Quiz pages: pages, question panel on a phone, Mark for review kept on reload, hand-in check with jumps', async ({ browser }) => {
  const QUIZ = '00000000-0000-4000-e183-000000000001'; const BANK = '00000000-0000-4000-e183-000000000002';
  const Q = [1, 2, 3, 4, 5, 6, 7].map((n) => `00000000-0000-4000-e183-00000000001${n}`);
  const pg = (await import('pg')).default;
  const db = new pg.Client({ connectionString: process.env.DB_URL ?? 'postgresql://postgres:postgres@127.0.0.1:54322/postgres' });
  await db.connect();
  await db.query(`insert into public.question_banks (id, title, owner_id) values ($1, 'E2E pages', '00000000-0000-4000-a000-000000000006')`, [BANK]);
  for (let k = 0; k < 7; k++) {
    await db.query(`insert into public.questions (id, bank_id, type, prompt, marks) values ($1, $2, 'short_answer', $3, 1)`, [Q[k], BANK, `Pages question ${k + 1}`]);
    await db.query(`insert into public.question_answer_keys (question_id, answer) values ($1, '{"accepted": ["yes"]}')`, [Q[k]]);
  }
  await db.query(`insert into public.assessments (id, title, class_id, status, max_attempts, results_visibility, created_by, questions_per_page)
    values ($1, 'Pages quiz (E2E)', '00000000-0000-4000-c000-000000000010', 'published', 1, 'manual', '00000000-0000-4000-a000-000000000006', 5)`, [QUIZ]);
  for (let k = 0; k < 7; k++) await db.query(`insert into public.assessment_questions (assessment_id, question_id, position) values ($1, $2, $3)`, [QUIZ, Q[k], k]);
  await db.query(`update public.platform_settings set value = 'true' where key = 'features.quiz_pages'`);

  const sc = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const s = await sc.newPage();
  const { login } = await import('./helpers');
  await login(s, 'student@profjero.test');
  await s.goto(`/learn/assessments/${QUIZ}`);
  await s.getByRole('button', { name: 'Start assessment' }).click();
  await expect(s).toHaveURL(/\/learn\/assessments\/attempt\//);
  const attemptId = s.url().split('/').pop()!;
  await expect(s.getByTestId('page-of')).toHaveText('Page 1 of 2');
  await expect(s.getByText('Pages question 5')).toBeVisible();
  await expect(s.getByText('Pages question 6')).toHaveCount(0);
  const boxes = s.getByPlaceholder('Type your answer');
  for (const k of [0, 1, 3, 4]) await boxes.nth(k).fill('yes');
  await s.getByTestId('mark-for-review').nth(2).click();
  await expect(s.getByTestId('mark-for-review').nth(2)).toHaveText('Marked for review');

  // On a phone the panel opens from the Questions button; states are named, not colour only.
  await s.getByTestId('open-question-panel').click();
  const panel = s.getByRole('dialog').getByTestId('question-panel');
  await expect(panel.getByRole('button', { name: 'Question 1: answered, on this page' })).toBeVisible();
  await expect(panel.getByRole('button', { name: 'Question 3: not answered, marked for review, on this page' })).toBeVisible();
  await expect(panel).toContainText('4 of 7 answered · 1 marked for review');
  await panel.getByRole('button', { name: /^Question 6:/ }).click();
  await expect(s.getByTestId('page-of')).toHaveText('Page 2 of 2');
  await boxes.nth(0).fill('yes');

  // Mark for review survives a reload (kept on the phone); answers were saved as usual.
  await s.reload();
  await expect(s.getByTestId('page-of')).toHaveText('Page 1 of 2');
  await expect(s.getByTestId('mark-for-review').nth(2)).toHaveText('Marked for review');

  // Hand-in check: numbers listed, each a jump back.
  await s.getByRole('button', { name: 'Submit' }).first().click();
  const check = s.getByTestId('hand-in-check');
  await expect(check).toContainText('2 unanswered: 3, 7');
  await expect(check).toContainText('1 marked for review: 3');
  await check.getByTestId('unanswered-list').getByRole('button', { name: 'Go to question 7' }).click();
  await expect(s.getByTestId('page-of')).toHaveText('Page 2 of 2');
  await expect(s.getByText('Pages question 7')).toBeInViewport();
  await s.getByPlaceholder('Type your answer').nth(1).fill('yes');
  await s.getByRole('button', { name: 'Hand in' }).click();
  await expect(check).toContainText('1 unanswered: 3');
  await s.getByRole('button', { name: 'Go back' }).click();
  await s.getByRole('button', { name: 'Hand in' }).click();
  await s.getByTestId('hand-in-confirm').click();
  await expect(s.getByText('Submitted', { exact: true }).first()).toBeVisible();
  const { rows } = await db.query(`select count(*)::int n from public.attempt_answers where attempt_id = $1 and response->>'text' = 'yes'`, [attemptId]);
  expect(rows[0].n).toBe(6);

  // Teacher setting.
  const { page: t, ctx: tc } = await asUser(browser, 'schoolteacher@profjero.test');
  await t.goto(`/teach/assessments/${QUIZ}?tab=settings`);
  await expect(t.getByTestId('questions-per-page')).toHaveValue('5');

  await db.query(`update public.platform_settings set value = 'false' where key = 'features.quiz_pages'`);
  await db.end();
  await sc.close(); await tc.close();
});

test('1.8c Live monitor and alerts: the teacher sees progress live, it stops while hidden, and an alert arrives', async ({ browser }) => {
  test.setTimeout(120_000);
  const QUIZ = '00000000-0000-4000-e184-000000000001'; const BANK = '00000000-0000-4000-e184-000000000002';
  const Q = [1, 2, 3].map((n) => `00000000-0000-4000-e184-00000000001${n}`);
  const pg = (await import('pg')).default;
  const db = new pg.Client({ connectionString: process.env.DB_URL ?? 'postgresql://postgres:postgres@127.0.0.1:54322/postgres' });
  await db.connect();
  await db.query(`insert into public.question_banks (id, title, owner_id) values ($1, 'E2E live', '00000000-0000-4000-a000-000000000006')`, [BANK]);
  for (let k = 0; k < 3; k++) await db.query(`insert into public.questions (id, bank_id, type, prompt, marks) values ($1, $2, 'short_answer', $3, 1)`, [Q[k], BANK, `Live question ${k + 1}`]);
  await db.query(`insert into public.assessments (id, title, class_id, status, max_attempts, duration_minutes, closes_at, results_visibility, created_by, integrity)
    values ($1, 'Live quiz (E2E)', '00000000-0000-4000-c000-000000000010', 'published', 1, 30, now() + interval '1 day', 'manual', '00000000-0000-4000-a000-000000000006', '{"leave_limit": 1, "on_limit": "warn"}')`, [QUIZ]);
  for (let k = 0; k < 3; k++) await db.query(`insert into public.assessment_questions (assessment_id, question_id, position) values ($1, $2, $3)`, [QUIZ, Q[k], k]);
  await db.query(`update public.platform_settings set value = 'true' where key in ('features.live_monitor', 'features.quiz_integrity')`);
  await db.query(`update public.platform_settings set value = '{"interval_seconds": 15}' where key = 'limits.live_monitor'`);
  await db.query(`update public.platform_settings set value = '{"enabled": true}' where key = 'limits.integrity_alerts'`);

  // The teacher opens the Live tab before the student starts.
  const { page: t, ctx: tc } = await asUser(browser, 'schoolteacher@profjero.test');
  let calls = 0;
  t.on('request', (r) => { if (r.url().includes('/rpc/live_monitor')) calls++; });
  await t.goto(`/teach/assessments/${QUIZ}?tab=live`);
  const row = t.getByTestId('live-row').filter({ hasText: 'Kofi Appiah' });
  await expect(row).toContainText('Not started');
  await expect(t.getByText('Live · updates every 15 s')).toBeVisible();

  // The student starts on a phone and answers.
  const sc = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const s = await sc.newPage();
  const { login } = await import('./helpers');
  await login(s, 'student@profjero.test');
  await s.goto(`/learn/assessments/${QUIZ}`);
  await s.getByRole('button', { name: 'Start assessment' }).click();
  await expect(s).toHaveURL(/\/learn\/assessments\/attempt\//);
  const attemptId = s.url().split('/').pop()!;
  await s.getByPlaceholder('Type your answer').fill('one');
  await s.getByRole('button', { name: 'Next' }).click();
  // Leaves twice for 10 s (limit 1): over the limit.
  for (let k = 0; k < 2; k++) {
    await s.evaluate(() => { Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true }); document.dispatchEvent(new Event('visibilitychange')); });
    await s.evaluate((id) => { const key = `pje:left:${id}`; const v = JSON.parse(localStorage.getItem(key)!); v.at -= 10_000; localStorage.setItem(key, JSON.stringify(v)); }, attemptId);
    await s.evaluate(() => { Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true }); document.dispatchEvent(new Event('visibilitychange')); });
    await s.getByTestId('back-to-quiz').click();
  }
  await expect.poll(async () => (await db.query(`select count(*)::int n from public.notifications where type = 'integrity_alert' and data->>'attempt_id' = $1`, [attemptId])).rows[0].n, { timeout: 15_000 }).toBe(1);

  // The teacher's view updates by itself.
  await expect(row).toContainText('Answering', { timeout: 25_000 });
  await expect(row).toContainText('1 of 3 answered');
  await expect(row).toContainText('2 flags · over the limit');
  await expect(row).toContainText(/\d+:\d\d left/);

  // Hidden page: no requests. Visible again: it catches up at once.
  await t.evaluate(() => { Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true }); document.dispatchEvent(new Event('visibilitychange')); });
  await expect(t.getByText('Paused while this page is hidden')).toBeVisible();
  const before = calls;
  await t.waitForTimeout(17_000);
  expect(calls).toBe(before);
  await t.evaluate(() => { Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true }); document.dispatchEvent(new Event('visibilitychange')); });
  await expect.poll(() => calls, { timeout: 5_000 }).toBeGreaterThan(before);

  // The alert, in the teacher's notifications.
  await t.goto('/notifications');
  await expect(t.getByText('Kofi Appiah left the quiz 2 times (limit 1)')).toBeVisible();

  await db.query(`update public.platform_settings set value = 'false' where key in ('features.live_monitor', 'features.quiz_integrity')`);
  await db.query(`update public.platform_settings set value = '{}' where key in ('limits.live_monitor', 'limits.integrity_alerts')`);
  await db.end();
  await sc.close(); await tc.close();
});

test('Course bin: an admin deletes a published course by typing its name, the owner loses it, and the admin restores it', async ({ browser }) => {
  const pg = (await import('pg')).default;
  const db = new pg.Client({ connectionString: process.env.DB_URL ?? 'postgresql://postgres:postgres@127.0.0.1:54322/postgres' });
  await db.connect();
  const C = '00000000-0000-4000-cb00-0000000000e1';
  await db.query(`insert into public.courses (id, slug, title, visibility, enrolment_method, status, owner_id, published_at)
                  values ($1, 'e2e-bin', 'E2E Bin Course', 'public', 'open', 'published', '00000000-0000-4000-a000-000000000002', now())`, [C]);
  await db.query(`insert into public.course_enrolments (course_id, user_id) values ($1, '00000000-0000-4000-a000-000000000003')`, [C]);
  try {
    const { page: o, ctx: oc } = await asUser(browser, 'owner@profjero.test');
    await o.goto(`/teach/courses/${C}`);
    await expect(o.getByText('Published.')).toBeVisible();
    await expect(o.getByTestId('delete-course')).toHaveCount(0);
    await db.query(`update public.platform_settings set value = 'true' where key = 'features.course_delete'`);
    await o.reload();
    await o.getByTestId('delete-course').click();
    await expect(o.getByTestId('delete-impact')).toContainText('1 enrolled student');
    await expect(o.getByTestId('confirm-delete-course')).toBeDisabled();
    await o.getByTestId('delete-course-name').fill('e2e bin course');
    await o.getByTestId('confirm-delete-course').click();
    await expect(o.getByText('Course moved to the bin')).toBeVisible();
    await expect(o).toHaveURL(/\/admin\/courses$/);

    const { page: t, ctx: tc } = await asUser(browser, 'teacher@profjero.test');
    await t.goto(`/teach/courses/${C}`);
    await expect(t.getByText('Published.')).toHaveCount(0);
    await tc.close();

    await o.getByLabel('Status').selectOption('deleted');
    const row = o.getByRole('row', { name: /E2E Bin Course/ });
    await expect(row).toBeVisible();
    await row.getByRole('button', { name: 'Restore' }).click();
    await expect(o.getByText('Course restored')).toBeVisible();
    await expect.poll(async () => (await db.query(`select status from public.courses where id = $1`, [C])).rows[0].status).toBe('published');
    await oc.close();
  } finally {
    await db.query(`update public.platform_settings set value = 'false' where key = 'features.course_delete'`);
    await db.query(`delete from public.courses where id = $1`, [C]);
    await db.end();
  }
});

test('1.2 Summary notes: Key points with Listen, copy to notes, autosave, search and delete', async ({ browser }) => {
  test.setTimeout(120_000);
  const pg = (await import('pg')).default;
  const db = new pg.Client({ connectionString: process.env.DB_URL ?? 'postgresql://postgres:postgres@127.0.0.1:54322/postgres' });
  await db.connect();
  const PY = '00000000-0000-4000-d000-000000000001'; const L2 = '00000000-0000-4000-d200-000000000002';
  await db.query(`insert into public.course_enrolments (course_id, user_id) values ($1, '00000000-0000-4000-a000-000000000003') on conflict do nothing`, [PY]);
  await db.query(`update public.platform_settings set value = 'true' where key = 'features.summary_notes'`);
  try {
    // Teacher writes the Key points.
    const { page: t, ctx: tc } = await asUser(browser, 'teacher@profjero.test');
    await t.goto(`/teach/courses/${PY}/lessons/${L2}`);
    await t.getByTestId('key-points-input').fill('A variable stores a value. Use = to give it one.');
    await t.getByRole('button', { name: 'Save key points' }).click();
    await expect(t.getByText('Key points saved')).toBeVisible();
    await tc.close();

    const { page: s, ctx: sc } = await asUser(browser, 'learner@profjero.test');
    // A stand-in for the phone's voice: records what is spoken and finishes each piece after 300 ms.
    await sc.addInitScript(() => {
      const w = window as unknown as Record<string, unknown>;
      const spoken: { text: string; lang: string; rate: number }[] = [];
      w.__spoken = spoken;
      class U { text: string; voice: { lang: string } | null = null; lang = ''; rate = 1; onend: (() => void) | null = null; onerror: ((e: { error: string }) => void) | null = null; constructor(t: string) { this.text = t; } }
      let current: U | null = null; let timer: number | undefined;
      const synth = {
        getVoices: () => [{ lang: 'en-US', localService: true, name: 'US' }, { lang: 'en-GB', localService: true, name: 'GB' }],
        speak: (u: U) => { current = u; spoken.push({ text: u.text, lang: u.voice?.lang ?? u.lang, rate: u.rate }); timer = window.setTimeout(() => { const c = current; current = null; c?.onend?.(); }, 300); },
        cancel: () => { window.clearTimeout(timer); const c = current; current = null; c?.onerror?.({ error: 'interrupted' }); },
        addEventListener: () => undefined, removeEventListener: () => undefined,
      };
      Object.defineProperty(window, 'speechSynthesis', { value: synth, configurable: true });
      Object.defineProperty(window, 'SpeechSynthesisUtterance', { value: U, configurable: true });
    });
    await s.goto(`/learn/courses/${PY}/lessons/${L2}`);
    const kp = s.getByTestId('key-points');
    await expect(kp).toContainText('A variable stores a value.');
    await kp.getByRole('radio', { name: '1.25×' }).click();
    await kp.getByRole('button', { name: 'Listen' }).click();
    await expect(kp.getByRole('button', { name: 'Pause' })).toBeVisible();
    await kp.getByRole('button', { name: 'Pause' }).click();
    await expect(kp.getByRole('button', { name: 'Resume' })).toBeVisible();
    await kp.getByRole('button', { name: 'Resume' }).click();
    await expect(kp.getByRole('button', { name: 'Listen' })).toBeVisible({ timeout: 5000 }); // finished reading
    const spoken = await s.evaluate(() => (window as unknown as { __spoken: { text: string; lang: string; rate: number }[] }).__spoken);
    expect(spoken[0]).toMatchObject({ lang: 'en-GB', rate: 1.25 });
    expect(spoken.at(-1)!.text).toContain('Use = to give it one.');
    await kp.getByRole('button', { name: 'Listen' }).click();
    await kp.getByRole('button', { name: 'Stop' }).click();
    await expect(kp.getByRole('button', { name: 'Listen' })).toBeVisible();

    // Copy to my notes opens the note on the My notes tab; extra words autosave after 10 s without typing.
    await kp.getByRole('button', { name: 'Copy to my notes' }).click();
    await expect(s.getByTestId('tab-notes')).toHaveAttribute('aria-selected', 'true');
    await expect(s.getByTestId('note-title')).toHaveValue('Key points: Variables and types');
    await s.getByTestId('note-body').press('End');
    await s.getByTestId('note-body').pressSequentially(' My example: age = 15');
    await expect(s.getByTestId('note-status')).toHaveAttribute('data-state', 'dirty');
    await expect(s.getByTestId('note-status')).toHaveAttribute('data-state', 'saved', { timeout: 15_000 });
    expect((await db.query(`select body from public.student_notes where title = 'Key points: Variables and types'`)).rows[0].body).toContain('age = 15');

    // A new note saves when the student leaves straight away.
    await s.goto('/learn/notes/new');
    await s.getByTestId('note-title').fill('Loops');
    await s.getByTestId('note-body').fill('for i in range(3): print(i)');
    await s.getByRole('link', { name: 'My notes' }).first().click();
    await expect(s.getByTestId('notes-list')).toContainText('Loops');
    await expect(s.getByTestId('notes-list')).toContainText('Key points: Variables and types');
    await expect(s.getByTestId('notes-usage')).toContainText('of 100,000 characters used');
    await s.waitForTimeout(1000);
    await expect(s, 'the late save must not pull the student back to the note').toHaveURL(/\/learn\/notes$/);

    await s.getByLabel('Search notes by title').fill('loop');
    await expect(s.getByTestId('notes-list').getByRole('listitem')).toHaveCount(1);
    await s.getByLabel('Search notes by title').fill('zzz');
    await expect(s.getByText('No notes match')).toBeVisible();
    await s.getByLabel('Search notes by title').fill('');
    await s.getByLabel('Course').selectOption({ label: 'General notes' });
    await expect(s.getByTestId('notes-list').getByRole('listitem')).toHaveCount(1);

    await s.getByRole('link', { name: /Loops/ }).click();
    await expect(s.getByTestId('note-body')).toHaveValue('for i in range(3): print(i)');
    await s.getByRole('button', { name: 'Delete' }).click();
    await s.getByRole('button', { name: 'Delete note' }).click();
    await expect(s).toHaveURL(/\/learn\/notes$/);
    expect((await db.query(`select count(*)::int n from public.student_notes where title = 'Loops'`)).rows[0].n).toBe(0);

    // The chosen speed is remembered on the phone.
    await s.goto(`/learn/courses/${PY}/lessons/${L2}`);
    await expect(s.getByTestId('key-points').getByRole('radio', { name: '1.25×' })).toHaveAttribute('aria-checked', 'true');
    await sc.close();
  } finally {
    await db.query(`update public.platform_settings set value = 'false' where key = 'features.summary_notes'`);
    await db.query(`delete from public.student_notes`);
    await db.query(`delete from public.lesson_key_points`);
    await db.end();
  }
});

test('1.3 Video lessons: link-only editor, no YouTube request before the tap, start/stop, Videos tab', async ({ browser }) => {
  test.setTimeout(120_000);
  const pg = (await import('pg')).default;
  const db = new pg.Client({ connectionString: process.env.DB_URL ?? 'postgresql://postgres:postgres@127.0.0.1:54322/postgres' });
  await db.connect();
  const PY = '00000000-0000-4000-d000-000000000001'; const L2 = '00000000-0000-4000-d200-000000000002';
  const ID = 'dQw4w9WgXcQ';
  await db.query(`insert into public.course_enrolments (course_id, user_id) values ($1, '00000000-0000-4000-a000-000000000003') on conflict do nothing`, [PY]);
  await db.query(`update public.platform_settings set value = 'true' where key = 'features.video_lessons'`);
  await db.query(`insert into public.lesson_blocks (lesson_id, type, position, content) values ($1, 'video', 90, $2)`, [L2, { source: 'youtube', id: ID, caption: 'Variables explained' }]);
  try {
    // Teacher: a video block is a link box (no upload), with a preview and start/stop for YouTube.
    const { page: t, ctx: tc } = await asUser(browser, 'teacher@profjero.test');
    await t.goto(`/teach/courses/${PY}/lessons/${L2}`);
    const ed = t.getByTestId('video-editor');
    await expect(ed).toBeVisible();
    await expect(ed.locator('input[type=file]')).toHaveCount(0);
    await expect(ed).toContainText("Upload to YouTube as Unlisted");
    await expect(ed).toContainText("set sharing to 'Anyone with the link — Viewer'");
    await ed.getByTestId('video-link').fill('https://drive.google.com/drive/folders/1AbCdEfGhIjKlMnOpQrStUvWxYz012345');
    await expect(ed).toContainText('Google Drive folder');
    await ed.getByTestId('video-link').fill(`https://youtu.be/${ID}?t=90`);
    await expect(ed.getByTestId('video-found')).toContainText('starts at 1:30');
    await ed.getByTestId('video-end').fill('2:00');
    await expect(ed.getByTestId('video-found')).toContainText('stops at 2:00');
    await expect.poll(async () => (await db.query(`select content from public.lesson_blocks where lesson_id = $1 and type = 'video'`, [L2])).rows[0]?.content, { timeout: 10_000 })
      .toEqual({ source: 'youtube', id: ID, start: 90, end: 120, caption: 'Variables explained' });
    await tc.close();

    // Learner: thumbnail only; the YouTube player loads only after the tap, at the right start and stop.
    const { page: s, ctx: sc } = await asUser(browser, 'learner@profjero.test');
    const youtube: string[] = [];
    await sc.route(/youtube(-nocookie)?\.com|ytimg\.com/, (r) => { youtube.push(r.request().url()); return r.fulfill({ status: 200, body: '' }); });
    await s.goto(`/learn/courses/${PY}/lessons/${L2}`);
    const play = s.getByTestId('video-play');
    await expect(play).toContainText('from 1:30');
    await s.waitForTimeout(500);
    expect(youtube.filter((u) => !u.includes('ytimg.com')), 'no YouTube page or player before the tap').toEqual([]);
    await play.click();
    const src = await s.getByTestId('video-player').getAttribute('src');
    expect(src).toContain(`https://www.youtube-nocookie.com/embed/${ID}?`);
    expect(src).toContain('start=90'); expect(src).toContain('end=120'); expect(src).toContain('rel=0');

    // Course page: Videos tab lists it by topic and opens the lesson at that video.
    await s.goto(`/learn/courses/${PY}`);
    await s.getByRole('tab', { name: 'Videos' }).click();
    await expect(s.getByTestId('course-videos')).toContainText('Variables explained');
    await s.getByTestId('course-videos').getByRole('link').first().click();
    await expect(s).toHaveURL(new RegExp(`/lessons/${L2}#video-1$`));
    await sc.close();
  } finally {
    await db.query(`delete from public.lesson_blocks where lesson_id = $1 and type = 'video'`, [L2]);
    await db.query(`update public.platform_settings set value = 'false' where key = 'features.video_lessons'`);
    await db.end();
  }
});

test('1.4 Group calls: leader starts, chat shows it, member sees the note and joins with mic and camera off', async ({ browser }) => {
  test.setTimeout(120_000);
  const pg = (await import('pg')).default;
  const db = new pg.Client({ connectionString: process.env.DB_URL ?? 'postgresql://postgres:postgres@127.0.0.1:54322/postgres' });
  await db.connect();
  const PY = '00000000-0000-4000-d000-000000000001'; const G = '00000000-0000-4000-cf00-000000000301';
  for (const u of ['00000000-0000-4000-a000-000000000003', '00000000-0000-4000-a000-000000000004']) {
    await db.query(`insert into public.course_enrolments (course_id, user_id) values ($1, $2) on conflict (course_id, user_id) do update set status = 'active'`, [PY, u]);
  }
  await db.query(`insert into public.study_groups (id, course_id, name, created_by) values ($1, $2, 'E2E call group', '00000000-0000-4000-a000-000000000002') on conflict do nothing`, [G, PY]);
  await db.query(`insert into public.study_group_members (group_id, user_id, role) values ($1, '00000000-0000-4000-a000-000000000003', 'leader'), ($1, '00000000-0000-4000-a000-000000000004', 'member') on conflict do nothing`, [G]);
  await db.query(`update public.platform_settings set value = 'true' where key = 'features.group_calls'`);
  try {
    // A member before any call: Join only, and "no call right now".
    const { page: m, ctx: mc } = await asUser(browser, 'learner2@profjero.test');
    await m.goto(`/connect/groups/${G}`);
    const card = m.getByTestId('group-call');
    await expect(card.getByRole('button', { name: 'Start group call' })).toHaveCount(0);
    await card.getByRole('button', { name: 'Join call' }).click();
    await expect(m.getByTestId('group-call-none')).toBeVisible();
    await m.getByRole('button', { name: 'Close' }).first().click();

    // The leader starts the call.
    const { page: l, ctx: lc } = await asUser(browser, 'learner@profjero.test');
    await l.goto(`/connect/groups/${G}`);
    await l.getByTestId('group-call').getByRole('button', { name: 'Start group call' }).click();
    await expect(l.getByTestId('group-call-dialog')).toContainText('sign in to Jitsi');
    await lc.close();

    // The member joins: the note, then a meet.jit.si link with mic and camera off, opening in a new tab.
    await m.reload();
    await expect(m.getByText('started a group call').first()).toBeVisible();
    await m.getByTestId('group-call').getByRole('button', { name: 'Join call' }).click();
    await expect(m.getByTestId('group-call-note')).toHaveText('Calls are for study. Your teacher can see when calls start. Don’t share the link outside your group.');
    const join = m.getByTestId('group-call-join');
    expect(await join.getAttribute('target')).toBe('_blank');
    const href = (await join.getAttribute('href'))!;
    expect(href).toMatch(/^https:\/\/meet\.jit\.si\/ProfJeroEdu-Group-[a-z0-9]{16}#/);
    expect(href).toContain('config.startWithAudioMuted=true');
    expect(href).toContain('config.startWithVideoMuted=true');
    await expect(m.getByRole('button', { name: 'End call' })).toHaveCount(0);
    await mc.close();
  } finally {
    await db.query(`delete from public.study_groups where id = $1`, [G]);
    await db.query(`update public.platform_settings set value = 'false' where key = 'features.group_calls'`);
    await db.end();
  }
});

test('Teacher live classes on Jitsi open in a new tab with microphone and camera off (no in-app option)', async ({ browser }) => {
  const pg = (await import('pg')).default;
  const db = new pg.Client({ connectionString: process.env.DB_URL ?? 'postgresql://postgres:postgres@127.0.0.1:54322/postgres' });
  await db.connect();
  const PY = '00000000-0000-4000-d000-000000000001';
  await db.query(`insert into public.course_enrolments (course_id, user_id) values ($1, '00000000-0000-4000-a000-000000000003') on conflict do nothing`, [PY]);
  // Saved earlier with "Hold the class inside ProfJero Edu" ticked: it must still open in a new tab.
  const { rows } = await db.query(`insert into public.live_sessions (title, course_id, host_id, provider, join_url, starts_at, duration_minutes, embed_in_app)
    values ('E2E Jitsi class', $1, '00000000-0000-4000-a000-000000000002', 'jitsi', 'https://meet.jit.si/ProfJeroEdu-e2e-class-1234abcd', now() - interval '5 minutes', 60, true) returning id`, [PY]);
  try {
    const { page: s, ctx } = await asUser(browser, 'learner@profjero.test');
    await ctx.route(/meet\.jit\.si/, (r) => r.fulfill({ status: 200, contentType: 'text/html', body: '<p>jitsi stand-in</p>' }));
    await s.goto(`/learn/live/${rows[0].id}`);
    await expect(s.getByRole('button', { name: 'Enter the classroom' })).toHaveCount(0);
    await expect(s.getByText('You join with your microphone and camera off.')).toBeVisible();
    const [popup] = await Promise.all([ctx.waitForEvent('page'), s.getByRole('button', { name: 'Join class now' }).click()]);
    await expect.poll(() => popup.url(), { timeout: 10_000 }).toContain('https://meet.jit.si/ProfJeroEdu-e2e-class-1234abcd#');
    expect(popup.url()).toContain('config.startWithAudioMuted=true');
    expect(popup.url()).toContain('config.startWithVideoMuted=true');
    await ctx.close();

    const { page: t, ctx: tc } = await asUser(browser, 'teacher@profjero.test');
    await t.goto('/teach/live');
    await expect(t.getByText('Hold the class inside ProfJero Edu')).toHaveCount(0);
    await tc.close();
  } finally {
    await db.query(`delete from public.live_sessions where id = $1`, [rows[0].id]);
    await db.end();
  }
});

test('Audit log shows Platform console switch changes: who, when, old and new value', async ({ browser }) => {
  const pg = (await import('pg')).default;
  const db = new pg.Client({ connectionString: process.env.DB_URL ?? 'postgresql://postgres:postgres@127.0.0.1:54322/postgres' });
  await db.connect();
  try {
    await db.query('begin');
    await db.query(`select set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-a000-000000000001","role":"authenticated"}', true)`);
    await db.query(`update public.platform_settings set value = 'true' where key = 'features.group_calls'`);
    await db.query('commit');
    const { page: o, ctx } = await asUser(browser, 'owner@profjero.test');
    await o.goto('/admin/audit');
    const row = o.getByRole('row').filter({ hasText: 'features.group_calls' }).first();
    await expect(row).toContainText('switch.changed');
    await expect(row).toContainText('Platform Owner');
    await expect(row.getByTestId('audit-setting')).toHaveText('off → on');
    await ctx.close();
  } finally {
    await db.query(`update public.platform_settings set value = 'false' where key = 'features.group_calls'`);
    await db.end();
  }
});
