/**
 * Notifications ▸ Campaigns' email and push composer (P90e · TASK-090e;
 * `CMS-1` §35 row 6; ADR-117; PRD §12 q731, q740–q742).
 *
 * Compose → preview → send, with the proof where the platform keeps it rather
 * than in the console's own text (P83d): the consenting account's inbox
 * (`GET /me/notifications`) holds the campaign, and the account in the same
 * city that never opted in holds nothing.
 *
 * - With `marketing_campaigns` off the send is refused, says nothing was sent
 *   and keeps what was typed (P88e).
 * - On, it is sent to the one consenting account; the other gets nothing.
 * - A second campaign to the same place inside `marketing.campaign_limit`'s
 *   window is refused with the wait.
 * - The Read-only Auditor reads the list and the campaign and is offered no
 *   composer.
 *
 * Needs `api-core`, `api-worker` (the fan-out) and `notification-worker` (the
 * inbox write). Each browser gets its own city, because the place window would
 * otherwise refuse the second browser's send. The flag is put back to the state
 * it was found in, and the campaigns sent to the seeded cities are removed.
 */

import { expect, test, type Cookie, type Page } from '@playwright/test';

import { sessionCookies, useSession } from './support/console';
import {
  STACK_REQUIRED,
  accessTokenFor,
  apiIsUp,
  cleanUpAccounts,
  cleanUpCampaigns,
  clearFlag,
  databaseIsLocal,
  enableFlag,
  flagState,
  giveHome,
  relaxInternalMfa,
  restoreFlagState,
  restoreInternalMfa,
  seedCity,
  seedConsumer,
  seedStaff,
  type StaffAccount,
} from './support/fixtures';

const PREFIX = 'p90e-campaign';
const FLAG = 'marketing_campaigns';
const RUN = Date.now().toString(36);
const API_BASE = `${process.env['NEXT_PUBLIC_API_URL'] ?? 'http://localhost:3001'}/api/v1`;

let admin: StaffAccount | undefined;
let auditor: StaffAccount | undefined;
let fan: StaffAccount | undefined;
let quiet: StaffAccount | undefined;
let city: { id: string; name: string } | undefined;
let flagBefore: string | undefined;
let adminSession: readonly Cookie[] = [];
let auditorSession: readonly Cookie[] = [];
let title = '';

test.describe.configure({ mode: 'serial' });

async function api<T>(
  method: 'GET' | 'PUT',
  path: string,
  token: string,
  body?: unknown,
): Promise<{ status: number; body: T }> {
  const response = await fetch(`${API_BASE}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(30_000),
  });
  const text = await response.text();
  return { status: response.status, body: (text.length === 0 ? null : JSON.parse(text)) as T };
}

/** The titles in an account's inbox. */
async function inboxTitles(account: StaffAccount): Promise<string[]> {
  const { status, body } = await api<{ items: { title: string }[] }>(
    'GET',
    '/me/notifications?limit=50',
    await accessTokenFor(account),
  );
  if (status !== 200) throw new Error(`GET /me/notifications answered ${String(status)}`);
  return body.items.map((item) => item.title);
}

/** Compose one campaign to the seeded city and get it to the preview. */
async function composeToPreview(page: Page, words: { title: string; body: string }): Promise<void> {
  if (city === undefined) throw new Error('no city');
  await page.goto(`/notifications/campaigns/email-push/new?city=${encodeURIComponent(city.name)}`);
  await expect(page.getByTestId('campaign-city-results')).toContainText('1 city found');

  await page.getByLabel('Who receives it').selectOption({ value: `city:${city.id}` });
  await expect(page.getByTestId('campaign-audience-count')).toContainText(
    `1 account in ${city.name} (city) has opted in to marketing`,
  );

  // WebKit can leave a controlled field empty after `fill()` (P88d): read it back.
  await expect(async () => {
    await page.getByLabel('Title', { exact: true }).fill(words.title);
    await expect(page.getByLabel('Title', { exact: true })).toHaveValue(words.title);
  }).toPass();
  await expect(async () => {
    await page.getByLabel('Message', { exact: true }).fill(words.body);
    await expect(page.getByLabel('Message', { exact: true })).toHaveValue(words.body);
  }).toPass();

  await page.getByRole('button', { name: 'Preview' }).click();
  const preview = page.getByTestId('campaign-preview');
  await expect(preview).toBeVisible();
  // One card per channel, each carrying the words as they will be sent.
  await Promise.all(
    ['Email', 'Push', 'In-app inbox'].map(async (channel) =>
      expect(preview.getByText(channel, { exact: true })).toBeVisible(),
    ),
  );
  await expect(preview.getByText(words.title).first()).toBeVisible();
}

test.beforeAll(async ({ browser, browserName }) => {
  test.skip(!(await apiIsUp()), STACK_REQUIRED);
  test.skip(!(await databaseIsLocal()), 'Refusing to seed a non-local database.');

  await relaxInternalMfa();
  admin = await seedStaff({ prefix: `${PREFIX}-admin`, role: 'super_admin' });
  auditor = await seedStaff({ prefix: `${PREFIX}-auditor`, role: 'readonly_auditor' });
  fan = await seedConsumer(`${PREFIX}-fan`);
  quiet = await seedConsumer(`${PREFIX}-quiet`);
  city = await seedCity(`${PREFIX}-${browserName}`);
  title = `Autumn in the city ${browserName} ${RUN}`;

  await giveHome(fan.userId, city.id);
  await giveHome(quiet.userId, city.id);
  // Consent is given the way the account gives it: its own settings write.
  const consent = await api('PUT', '/me/notification-preferences', await accessTokenFor(fan), {
    category: 'marketing',
    email: true,
    sms: false,
    push: true,
    inbox: true,
    marketingOptIn: true,
  });
  expect(consent.status).toBe(200);

  flagBefore = await flagState(FLAG);
  await clearFlag(FLAG);

  adminSession = await sessionCookies(browser, admin);
  auditorSession = await sessionCookies(browser, auditor);
});

test.afterAll(async () => {
  if (city !== undefined) await cleanUpCampaigns(city.id);
  if (flagBefore !== undefined) await restoreFlagState(FLAG, flagBefore);
  await restoreInternalMfa();
  await cleanUpAccounts(PREFIX);
});

test('the send is refused while the switch is off, and keeps what was typed', async ({ page }) => {
  await useSession(page, adminSession);
  await composeToPreview(page, { title, body: 'Two for one at every market this weekend.' });

  await page.getByRole('button', { name: 'Send to 1 account' }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'switched off' })).toContainText(
    'Nothing was sent.',
  );

  await page.getByRole('button', { name: 'Edit' }).click();
  await expect(page.getByLabel('Title', { exact: true })).toHaveValue(title);
  expect(await inboxTitles(fan as StaffAccount)).not.toContain(title);
});

test('reaches the consenting account in the place, and nobody else', async ({ page }) => {
  // The fan-out and the inbox write run in two workers; the poll below waits up to 90 s.
  test.setTimeout(150_000);
  await enableFlag(FLAG);
  await useSession(page, adminSession);
  await composeToPreview(page, { title, body: 'Two for one at every market this weekend.' });

  await page.getByRole('button', { name: 'Send to 1 account' }).click();
  await expect(page).toHaveURL(
    /\/notifications\/campaigns\/email-push\/[0-9a-f-]{36}\?sent=sent$/u,
  );
  await expect(page.getByTestId('campaign-sent').filter({ visible: true })).toContainText(
    `1 consenting account in ${city?.name ?? ''}`,
  );

  // The inbox item is the notification engine's write, after api-worker's fan-out.
  await expect
    .poll(async () => inboxTitles(fan as StaffAccount), {
      timeout: 90_000,
      message:
        'the consenting account never got the campaign — are api-worker and notification-worker running?',
    })
    .toContain(title);
  expect(await inboxTitles(quiet as StaffAccount)).not.toContain(title);

  // The console's counts catch up with the fan-out.
  await expect
    .poll(
      async () => {
        await page.reload();
        return page.getByTestId('campaign-addressed').filter({ visible: true }).textContent();
      },
      { timeout: 60_000 },
    )
    .toBe('1');
});

test('a second campaign to the place inside its window is refused with the wait', async ({
  page,
}) => {
  await useSession(page, adminSession);
  const again = `${title} again`;
  await composeToPreview(page, { title: again, body: 'And one more thing.' });

  await page.getByRole('button', { name: 'Send to 1 account' }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'already had 1 campaign' })).toContainText(
    /Another can be sent in \d+ hours?/u,
  );
  expect(await inboxTitles(fan as StaffAccount)).not.toContain(again);
});

test('the Read-only Auditor reads the campaigns and is offered no composer', async ({ page }) => {
  await useSession(page, auditorSession);
  await page.goto('/notifications/campaigns');
  await expect(page.getByRole('link', { name: title, exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: 'New email or push campaign' })).toHaveCount(0);

  await page.getByRole('link', { name: title, exact: true }).click();
  await expect(page.getByTestId('campaign-detail')).toContainText('Opted in at send');
  await expect(page.getByTestId('campaign-detail')).not.toContainText('@');

  await page.goto('/notifications/campaigns/email-push/new');
  await expect(page.getByText('Sending a campaign needs permission.campaign.send')).toBeVisible();
  await expect(page.getByTestId('campaign-composer')).toHaveCount(0);
});
