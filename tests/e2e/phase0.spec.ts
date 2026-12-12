import { test, expect } from '@playwright/test';
import { asUser } from './helpers';

test.describe('phone', () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test('white-screen fallback: if the app cannot start, the phone shows help and reports it', async ({ page }) => {
    // Simulate an old iPhone that cannot run the app bundle.
    await page.route(/\/assets\/index-.*\.js$/, (r) => r.abort());
    const reported = page.waitForRequest((r) => r.url().endsWith('/api/client-error') && r.method() === 'POST', { timeout: 15_000 });
    await page.goto('/');
    await expect(page.getByRole('alert')).toContainText('This page could not load on your phone', { timeout: 12_000 });
    await expect(page.getByRole('button', { name: 'Reload' })).toBeVisible();
    await reported;
  });

  test('learner sees “My group” on the class page', async ({ browser }) => {
    const { page, ctx } = await asUser(browser, 'student@profjero.test');
    await page.goto('/learn/classes');
    await page.locator('a[href^="/learn/classes/"]').first().click();
    await expect(page.getByTestId('my-group')).toBeVisible();
    await ctx.close();
  });
});

test('owner switches the AI off in Usage limits and learners are told', async ({ browser }) => {
  const { page: o, ctx: oc } = await asUser(browser, 'owner@profjero.test');
  await o.goto('/admin/limits');
  await expect(o.getByRole('heading', { name: 'Usage limits & switches' })).toBeVisible();
  const sw = o.getByTestId('switch-ai');
  await sw.uncheck({ force: true });
  await expect(o.getByText(/Off: Learners and teachers see/)).toBeVisible();
  const settings = await o.evaluate(async () => (await fetch('/api/health')).ok);
  expect(settings).toBe(true);
  // Turn it back on so other tests are unaffected.
  await sw.check({ force: true });
  await expect(o.getByText(/Off: Learners and teachers see/)).toHaveCount(0);
  await oc.close();
});

test('Usage limits opens when something was used this week but not yet today (the summary leaves "today" empty)', async ({ browser }) => {
  const pg = (await import('pg')).default;
  const db = new pg.Client({ connectionString: process.env.DB_URL ?? 'postgresql://postgres:postgres@127.0.0.1:54322/postgres' });
  await db.connect();
  const KWAME = '00000000-0000-4000-a000-000000000003';
  await db.query(`delete from public.usage_counters where metric in ('uploads', 'messages') and day = (now() at time zone 'Africa/Accra')::date`);
  await db.query(`insert into public.usage_counters (user_id, metric, day, count) values ($1, 'uploads', (now() at time zone 'Africa/Accra')::date - 2, 2), ($1, 'messages', (now() at time zone 'Africa/Accra')::date - 3, 4)
    on conflict (user_id, metric, day) do update set count = excluded.count`, [KWAME]);
  try {
    const { page: o, ctx: oc } = await asUser(browser, 'owner@profjero.test');
    await o.goto('/admin/limits');
    await expect(o.getByRole('heading', { name: 'Usage limits & switches' })).toBeVisible();
    await expect(o.getByText('This page hit a snag')).toHaveCount(0);
    await expect(o.getByText('Today: 0').first()).toBeVisible();
    await oc.close();
  } finally {
    await db.query(`delete from public.usage_counters where user_id = $1 and metric in ('uploads', 'messages')`, [KWAME]);
    await db.end();
  }
});
