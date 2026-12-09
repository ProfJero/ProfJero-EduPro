import { test, expect } from '@playwright/test';
import { asUser } from './helpers';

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
    await expect(l.getByText('Correct answer: Yes')).toBeVisible();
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
