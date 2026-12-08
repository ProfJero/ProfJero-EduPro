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
  const items = l.getByTestId('history-list').locator('li');
  await expect(items).toHaveCount(20);
  await expect(items.first()).toContainText('History check 01'); // newest first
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
