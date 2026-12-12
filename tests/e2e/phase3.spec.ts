import { test, expect, type Page } from '@playwright/test';
import { asUser, login } from './helpers';

const DB_URL = process.env.DB_URL ?? 'postgresql://postgres:postgres@127.0.0.1:54322/postgres';
/** Client-side navigation (what tapping a link does), so it works without the network. */
const go = (p: Page, url: string) => p.evaluate((u) => { window.history.pushState({}, '', u); window.dispatchEvent(new PopStateEvent('popstate')); }, url);

test('3.1 Offline mode: download a course and a practice quiz, read and answer offline with the offline bar, then it syncs', async ({ browser }) => {
  test.setTimeout(150_000);
  const pg = (await import('pg')).default;
  const db = new pg.Client({ connectionString: DB_URL });
  await db.connect();
  const PY = '00000000-0000-4000-d000-000000000001'; const L2 = '00000000-0000-4000-d200-000000000002';
  const STUDENT = '00000000-0000-4000-a000-000000000007'; const CLASS = '00000000-0000-4000-c000-000000000010';
  const TEACHER = '00000000-0000-4000-a000-000000000006';
  const BANK = '00000000-0000-4000-e000-0000000032b0'; const Q1 = '00000000-0000-4000-e100-000000003201';
  const QUIZ = '00000000-0000-4000-e300-000000003201';
  await db.query(`
    insert into public.course_enrolments (course_id, user_id) values ('${PY}', '${STUDENT}') on conflict (course_id, user_id) do update set status = 'active';
    insert into public.question_banks (id, title, owner_id) values ('${BANK}', 'Offline E2E bank', '${TEACHER}');
    insert into public.questions (id, bank_id, type, prompt) values ('${Q1}', '${BANK}', 'multiple_choice', 'Which keeps a value?');
    insert into public.question_options (id, question_id, label, position) values
      ('00000000-0000-4000-e200-000000003211', '${Q1}', 'A variable', 0), ('00000000-0000-4000-e200-000000003212', '${Q1}', 'A comment', 1);
    insert into public.question_answer_keys (question_id, answer) values ('${Q1}', '{"correct":["00000000-0000-4000-e200-000000003211"]}');
    insert into public.assessments (id, title, kind, class_id, status, max_attempts, results_visibility, created_by)
      values ('${QUIZ}', 'Offline practice (E2E)', 'practice', '${CLASS}', 'published', 3, 'immediate', '${TEACHER}');
    insert into public.assessment_questions (assessment_id, question_id, position) values ('${QUIZ}', '${Q1}', 0);
    update public.platform_settings set value = 'true' where key in ('features.offline_mode', 'features.quiz_integrity');`);
  try {
    expect((await db.query(`select offline_ok from public.assessments where id = $1`, [QUIZ])).rows[0].offline_ok).toBe(true);
    const { page: s, ctx: sc } = await asUser(browser, 'student@profjero.test');
    await s.setViewportSize({ width: 390, height: 844 });

    // 1. Download the whole course: the size is shown first.
    await s.goto(`/learn/courses/${PY}`);
    await s.getByTestId('download-course').first().click();
    const size = s.getByTestId('download-size');
    await expect(size).toContainText('Videos stay online');
    await expect(size).toContainText('50 MB');
    await s.getByRole('dialog').getByRole('button', { name: /^Download / }).click();
    await expect(s.getByTestId('download-done').first()).toBeVisible();

    // 2. Download the practice quiz (starts the attempt; questions only).
    await s.goto(`/learn/assessments/${QUIZ}`);
    await s.getByTestId('download-quiz').click();
    await expect(s.getByText('Ready to answer offline').first()).toBeVisible();
    await s.getByRole('link', { name: 'Open' }).click();
    await expect(s.getByText('Which keeps a value?')).toBeVisible();
    const attemptUrl = new URL(s.url()).pathname;

    // 3. Settings › Offline lists it with the space used.
    await s.goto('/settings?tab=offline');
    await expect(s.getByTestId('offline-used')).toContainText('of 50 MB used');
    await expect(s.getByTestId('offline-downloads')).toContainText('Python Foundations');
    // Load the lesson once online so its code is on the phone, like a real visit (the service worker does this too).
    await s.goto(`/learn/courses/${PY}/lessons/${L2}`);
    await expect(s.getByText('A variable is a name that refers to a value.')).toBeVisible();
    await go(s, '/settings?tab=offline');
    await expect(s.getByTestId('offline-used')).toBeVisible();

    // 4. Offline: the bar shows and internet-only things are greyed out, not broken.
    await sc.setOffline(true);
    await expect(s.getByTestId('offline-bar')).toContainText('You’re offline — showing downloaded lessons');
    const greyed = await s.evaluate(() => {
      const el = document.querySelector('[data-online-only]');
      return el ? { opacity: getComputedStyle(el).opacity, events: getComputedStyle(el).pointerEvents } : null;
    });
    expect(greyed).toEqual({ opacity: '0.4', events: 'none' });

    // 5. The downloaded lesson opens offline.
    await go(s, `/learn/courses/${PY}/lessons/${L2}`);
    await expect(s.getByText('A variable is a name that refers to a value.')).toBeVisible();

    // 6. Answer the practice quiz offline and hand it in on the phone.
    await go(s, attemptUrl);
    await s.getByLabel('A variable').check();
    await expect(s.getByTestId('saved-on-phone')).toBeVisible();
    await expect(s.getByText('Not saved — retrying')).toHaveCount(0);
    await s.getByRole('button', { name: 'Review & submit' }).click();
    await s.getByRole('button', { name: 'Submit now' }).click();
    await expect(s.getByTestId('handed-in-offline')).toContainText('Handed in on this phone');
    await expect(s.getByText(/You left the quiz/)).toHaveCount(0);
    // Closing and reopening the app without internet: it opens from the phone, still signed in, with the hand-in kept.
    await s.reload();
    await expect(s.getByTestId('handed-in-offline')).toContainText('Handed in on this phone');
    await expect(s.getByTestId('offline-bar')).toBeVisible();
    // ...and so does a downloaded lesson.
    await go(s, `/learn/courses/${PY}/lessons/${L2}`);
    await expect(s.getByText('A variable is a name that refers to a value.')).toBeVisible();
    await go(s, attemptUrl);
    await expect(s.getByTestId('handed-in-offline')).toBeVisible();
    expect((await db.query(`select status from public.assessment_attempts where assessment_id = $1 and user_id = $2`, [QUIZ, STUDENT])).rows[0].status).toBe('in_progress');

    // 7. Back online: it is sent by itself and marked on the server.
    await sc.setOffline(false);
    await expect(s.getByText('“Offline practice (E2E)” handed in')).toBeVisible();
    await expect(s.getByTestId('offline-bar')).toHaveCount(0);
    const row = (await db.query(`select a.status, r.score from public.assessment_attempts a left join public.assessment_results r on r.attempt_id = a.id where a.assessment_id = $1 and a.user_id = $2`, [QUIZ, STUDENT])).rows[0];
    expect(row.status).not.toBe('in_progress');
    expect(Number(row.score)).toBe(1);

    // 8. "Remove all downloads" empties the phone.
    await s.goto('/settings?tab=offline');
    await s.getByRole('button', { name: 'Remove all downloads' }).click();
    await s.getByRole('dialog').getByRole('button', { name: /Remove/ }).click();
    await expect(s.getByTestId('offline-used')).toContainText('0 MB of 50 MB used');
    await sc.close();
  } finally {
    await db.query(`
      delete from public.assessments where id = '${QUIZ}';
      delete from public.question_banks where id = '${BANK}';
      update public.platform_settings set value = 'false' where key in ('features.offline_mode', 'features.quiz_integrity');`);
    await db.end();
  }
});

test('3.1 Offline mode: "connected" but nothing loads (data used up) is treated as offline, and it recovers by itself', async ({ browser }) => {
  test.setTimeout(150_000);
  const pg = (await import('pg')).default;
  const db = new pg.Client({ connectionString: DB_URL });
  await db.connect();
  const PY = '00000000-0000-4000-d000-000000000001'; const L2 = '00000000-0000-4000-d200-000000000002';
  const STUDENT = '00000000-0000-4000-a000-000000000007';
  await db.query(`
    insert into public.course_enrolments (course_id, user_id) values ('${PY}', '${STUDENT}') on conflict (course_id, user_id) do update set status = 'active';
    update public.platform_settings set value = 'true' where key = 'features.offline_mode';`);
  try {
    const { page: s, ctx: sc } = await asUser(browser, 'student@profjero.test');
    await s.setViewportSize({ width: 390, height: 844 });
    await s.goto(`/learn/courses/${PY}/lessons/${L2}`);
    await s.getByTestId('download-lesson').first().click();
    await s.getByRole('dialog').getByRole('button', { name: /^Download / }).click();
    await expect(s.getByTestId('download-done').first()).toBeVisible();
    await s.goto('/learn');
    await expect(s.getByTestId('offline-bar')).toHaveCount(0);

    // The phone still says "connected", but no request to the server gets through.
    const db54321 = /127\.0\.0\.1:54321|localhost:54321/;
    await sc.route(db54321, (r) => r.abort('internetdisconnected'));
    expect(await s.evaluate(() => navigator.onLine)).toBe(true);
    await go(s, `/learn/courses/${PY}`);
    await expect(s.getByTestId('offline-bar')).toBeVisible();
    await go(s, `/learn/courses/${PY}/lessons/${L2}`);
    await expect(s.getByText('A variable is a name that refers to a value.')).toBeVisible();
    // Closing and reopening the app in this state: it opens, signed in, with the offline bar and the lesson.
    await s.reload();
    await expect(s.getByText('A variable is a name that refers to a value.')).toBeVisible();
    await expect(s.getByTestId('offline-bar')).toBeVisible();

    // The data comes back: within about 30 seconds the app notices by itself and the bar goes.
    await sc.unroute(db54321);
    await expect(s.getByTestId('offline-bar')).toHaveCount(0, { timeout: 45_000 });
    await sc.close();
  } finally {
    await db.query(`update public.platform_settings set value = 'false' where key = 'features.offline_mode';`);
    await db.end();
  }
});

test('3.1 Offline mode: Settings › Offline tells iPhone users to add the app to the Home Screen; Android users do not see it', async ({ browser }) => {
  const pg = (await import('pg')).default;
  const db = new pg.Client({ connectionString: DB_URL });
  await db.connect();
  await db.query(`update public.platform_settings set value = 'true' where key = 'features.offline_mode';`);
  try {
    const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 16_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.6 Mobile/15E148 Safari/604.1';
    const ANDROID = 'Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36';
    for (const [ua, shown] of [[IPHONE, 1], [ANDROID, 0]] as const) {
      const ctx = await browser.newContext({ userAgent: ua, viewport: { width: 390, height: 844 } });
      const p = await ctx.newPage();
      await login(p, 'student@profjero.test');
      await p.goto('/settings?tab=offline');
      await expect(p.getByTestId('offline-used')).toBeVisible();
      await expect(p.getByTestId('offline-ios-note')).toHaveCount(shown);
      if (shown) await expect(p.getByTestId('offline-ios-note')).toContainText('add ProfJero EduPro to your Home Screen so downloads aren’t removed after a week without use.');
      await ctx.close();
    }
  } finally {
    await db.query(`update public.platform_settings set value = 'false' where key = 'features.offline_mode';`);
    await db.end();
  }
});
