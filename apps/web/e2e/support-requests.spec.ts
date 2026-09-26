/**
 * `/settings/support` in a browser (TASK-092i over TASK-092g's
 * `/me/support-requests`; feature map §39 "support-tier routing", §38).
 *
 * ## What it proves
 *
 * 1. **A request is filed and stored**: the form's words become a row, the
 *    list shows it as waiting after the redirect, and a Priority badge exactly
 *    when the stored tier is `priority` (whatever the default plan grants).
 * 2. **A refusal keeps the words**: with `support.open_requests_max` (5) open,
 *    the next filing is refused with the reason, nothing is stored, and the
 *    subject and description are still in the form (P88e).
 * 3. **The switch stops new requests, never the list**: with
 *    `support_requests` off, the form is gone and says why, and every request
 *    already filed is still listed.
 */

import { AxeBuilder } from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

import { API_REQUIRED, apiIsUp, freshAccount, registerThroughForm } from './support/api';
import {
  cleanUpAccounts,
  cleanUpSupportRequestsOf,
  DATABASE_REQUIRED,
  databaseIsLocal,
  flagStateOf,
  plantOpenSupportRequests,
  restoreFlagState,
  supportRequestsOf,
  userIdByDisplayName,
} from './support/fixtures';

const PREFIX = 'p92isup';
const FLAG = 'support_requests';

/** Fill a field and read it back — WebKit can leave a controlled input empty (P88d). */
async function fillField(page: Page, label: string, value: string): Promise<void> {
  const field = page.getByLabel(label, { exact: true });
  await expect(async () => {
    await field.fill(value);
    await expect(field).toHaveValue(value);
  }).toPass();
}

test.describe('support requests (P92i)', () => {
  test.describe.configure({ mode: 'serial' });

  let page: Page;
  let userId = '';
  let flagWas: string | undefined;

  test.beforeAll(async ({ browser }) => {
    test.setTimeout(120_000);
    if (!(await databaseIsLocal()) || !(await apiIsUp())) return;
    await cleanUpAccounts(PREFIX);
    flagWas = await flagStateOf(FLAG);
    await restoreFlagState(FLAG, 'enabled');

    page = await (await browser.newContext()).newPage();
    const account = freshAccount();
    account.displayName = `${PREFIX} ${account.displayName}`;
    await registerThroughForm(page, account);
    userId = await userIdByDisplayName(account.displayName);
  });

  test.afterAll(async () => {
    if (!(await databaseIsLocal())) return;
    if (userId !== '') await cleanUpSupportRequestsOf(userId);
    if (flagWas !== undefined) await restoreFlagState(FLAG, flagWas);
    await cleanUpAccounts(PREFIX);
    await page?.context().close();
  });

  test('files a request that is stored and listed as waiting', async () => {
    test.skip(!(await databaseIsLocal()), DATABASE_REQUIRED);
    test.skip(userId === '', API_REQUIRED);

    await page.goto('/settings');
    await page.getByRole('link', { name: /Help and support/u }).click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Help and support');
    await expect(page.getByText("You haven't asked for help yet.")).toBeVisible();

    await fillField(page, 'Subject', `${PREFIX} photo upload`);
    await fillField(page, 'What happened?', 'The app will not let me change my photo.');
    await page.getByRole('button', { name: 'Send request' }).click();

    await expect(page.getByTestId('support-filed').filter({ visible: true })).toHaveText(
      "Sent. We'll get back to you.",
    );
    const listed = page.getByTestId('support-request').filter({ visible: true });
    await expect(listed).toHaveCount(1);
    await expect(listed.first()).toContainText(`${PREFIX} photo upload`);
    await expect(listed.first()).toContainText('Waiting');

    const stored = await supportRequestsOf(userId);
    expect(stored.map(({ subject, status }) => ({ subject, status }))).toEqual([
      { subject: `${PREFIX} photo upload`, status: 'open' },
    ]);
    // WCAG 2.1 AA with the form and a listed request on screen; contrast is
    // tracked by a11y.spec.ts's own test, as there.
    const { violations } = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
      .disableRules(['color-contrast'])
      .analyze();
    expect(violations.map((violation) => violation.id)).toEqual([]);

    // The tier is the member's plan's `support.priority` at filing — whatever the
    // default plan grants on this database — and the page says which it was.
    await expect(listed.first().getByText('Priority', { exact: true })).toHaveCount(
      stored[0]?.tier === 'priority' ? 1 : 0,
    );
  });

  test('a refusal says why and keeps what was written', async () => {
    test.skip(userId === '', API_REQUIRED);
    // One is open already; four more meets the shipped cap of five.
    await plantOpenSupportRequests(userId, 4);

    await page.goto('/settings/support');
    await fillField(page, 'Subject', `${PREFIX} second problem`);
    await fillField(page, 'What happened?', 'Payments page shows the wrong currency.');
    await page.getByRole('button', { name: 'Send request' }).click();

    // Next's route announcer is also `role="alert"`; the refusal is the one with words.
    await expect(
      page.getByRole('alert').filter({ hasText: 'Nothing was sent' }).filter({ visible: true }),
    ).toContainText('You already have as many open requests as we can take. Nothing was sent');
    await expect(page.getByLabel('Subject', { exact: true })).toHaveValue(
      `${PREFIX} second problem`,
    );
    await expect(page.getByLabel('What happened?', { exact: true })).toHaveValue(
      'Payments page shows the wrong currency.',
    );
    expect((await supportRequestsOf(userId)).map((row) => row.subject)).not.toContain(
      `${PREFIX} second problem`,
    );
  });

  test('switched off, the form is gone and the list stays', async () => {
    test.skip(userId === '', API_REQUIRED);
    await restoreFlagState(FLAG, 'disabled');

    await page.goto('/settings/support');
    await expect(page.getByTestId('support-closed').filter({ visible: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Send request' })).toHaveCount(0);
    await expect(page.getByTestId('support-request').filter({ visible: true })).toHaveCount(5);
  });
});
