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
