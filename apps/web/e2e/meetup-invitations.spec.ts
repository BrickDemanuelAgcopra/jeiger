/* oxlint-disable no-await-in-loop -- each loop drives ONE page in sequence. */
/**
 * Inviting a Meetup's guests by email, end to end (TASK-174 · `NOT-3`,
 * `EVT-13`; PRD §12 q1277–q1279, q1282).
 *
 *  1. The **host** makes a Meetup from a card, gives it a date, publishes it,
 *     and on the edit page checks a typed list — one address and one line
 *     that is not one — and sends the one; then a CSV file with another.
 *  2. The **invitee** reads their invitation **from the mail the worker
 *     delivered to Mailpit**, follows its link, lands on the event page with
 *     no token in the address bar, and answers Going without an account.
 *  3. The host sees them Going and the other guest Sent, copies the other's
 *     link, and finds the event's share QR on its page, as SVG and PNG.
 *
 * axe on the invite panel. Fixtures: the listing and venue,
 * `allowEventCreation`, the `event.guest_import` cell (revoked after), and the
 * three flags restored to what they were.
 */

import { AxeBuilder } from '@axe-core/playwright';
import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';

import { API_REQUIRED, apiIsUp, freshAccount, registerThroughForm } from './support/api';
import {
  allowEventCreation,
  cleanUp,
  cleanUpAccounts,
  cleanUpEvents,
  clearFeedOrderCache,
  DATABASE_REQUIRED,
  databaseIsLocal,
  enableFlag,
  flagStateOf,
  grantConsumerCapability,
  makeVenue,
  restoreFlagState,
  revokeConsumerCapability,
  seedListing,
  userIdByDisplayName,
  type SeededListing,
} from './support/fixtures';
import { MAILBOX_REQUIRED, mailboxIsUp, waitForMail } from './support/mailbox';

const PREFIX = 'p174inv';
const EDGE = { 'cf-ipcountry': 'CA' } as const;
const FLAGS = ['meetup_rsvp', 'meetup_guest_import', 'event_share_qr'] as const;

let listing: SeededListing;
const flagsFound = new Map<string, string>();

interface Person {
  readonly context: BrowserContext;
  readonly page: Page;
  readonly userId: string;
}

async function host(browser: Browser): Promise<Person> {
  const context = await browser.newContext({ extraHTTPHeaders: EDGE });
  const page = await context.newPage();
  const account = freshAccount();
  account.displayName = `${PREFIX} Olive ${account.displayName}`;
  await registerThroughForm(page, account);
  return { context, page, userId: await userIdByDisplayName(account.displayName) };
}

async function createMeetupFromCard(page: Page, productName: string): Promise<void> {
  const card = page.getByRole('article').filter({ hasText: productName }).first();
  await card.getByRole('button', { name: `More actions for ${productName}` }).click();
  await expect(page.getByRole('menu').first()).toBeVisible();
  const direct = page.getByRole('menuitem', { name: 'Create Meetup', exact: true });
  if ((await direct.count()) > 0) {
    await direct.click();
  } else {
    const submenu = page.getByRole('menuitem', { name: /^Create Event/u });
    await submenu.focus();
    await page.keyboard.press('ArrowRight');
    const meetup = page.getByRole('menuitem', { name: /^Meetup Event/u });
    await expect(meetup).toBeFocused();
    await page.keyboard.press('Enter');
  }
  await page.waitForURL(/\/events\/new\?draft=/u);
}

function daysAhead(days: number): string {
  return new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
}

/** The invitation link in a mail, as a path on this site (the mail names the configured origin). */
function invitationPath(mail: { text: string; html: string }): string {
  const found = /https?:\/\/[^\s"'<>]+\/events\/[0-9a-f-]{36}\/rsvp\?t=[A-Za-z0-9_-]{43}/u.exec(
    `${mail.text}\n${mail.html}`,
  );
  expect(found, 'the invitation mail carries its link').not.toBeNull();
  const url = new URL((found?.[0] ?? '').replaceAll('&amp;', '&'));
  return `${url.pathname}${url.search}`;
}

test.describe('Meetup invitations by email (TASK-174)', () => {
  test.describe.configure({ mode: 'serial' });

  test.beforeAll(async () => {
    test.skip(!(await apiIsUp()), API_REQUIRED);
    test.skip(!(await databaseIsLocal()), DATABASE_REQUIRED);
    test.skip(!(await mailboxIsUp()), MAILBOX_REQUIRED);
    await cleanUpEvents(PREFIX);
    await cleanUp(PREFIX);
    listing = await seedListing({ prefix: PREFIX, open: true });
    await makeVenue(listing.businessId);
    await enableFlag('masonry_home_v2');
    await clearFeedOrderCache();
    for (const key of FLAGS) {
      flagsFound.set(key, await flagStateOf(key));
      await enableFlag(key);
    }
  });

  test.afterAll(async () => {
    if (!(await databaseIsLocal())) return;
    for (const [key, state] of flagsFound) await restoreFlagState(key, state);
    await revokeConsumerCapability('event.guest_import');
    await cleanUpEvents(PREFIX);
    await cleanUp(PREFIX);
    await cleanUpAccounts(PREFIX);
  });

  test('typed and CSV invitations, the mailed link, an answer without an account, the share QR', async ({
    browser,
  }) => {
    test.setTimeout(420_000);
    const olive = await host(browser);
    await allowEventCreation(olive.userId, { dateMode: false });
    await grantConsumerCapability('event.guest_import', true, olive.userId);
    const page = olive.page;
    const stamp = Date.now().toString(36);
    const ana = `${PREFIX}-ana-${stamp}@example.com`;
    const ben = `${PREFIX}-ben-${stamp}@example.com`;

    /* --- A published Meetup --------------------------------------------- */
    await page.goto('/');
    await createMeetupFromCard(page, listing.productName);
    await page.getByLabel('Title').fill(`${PREFIX} picnic ${stamp}`);
    await page.getByRole('button', { name: 'Continue' }).click();
    await page.waitForURL(/\/events\/[0-9a-f-]{36}\/edit$/u);
    const eventId = /\/events\/([0-9a-f-]{36})\/edit$/u.exec(page.url())?.[1] ?? '';
    const details = page.getByRole('form', { name: 'Event details' });
    await details.getByLabel('Date').fill(daysAhead(12));
    await details.getByLabel('Start time').fill('13:00');
    await details.getByLabel('Time zone').selectOption('America/Toronto');
    await details.getByLabel('Duration (minutes)').fill('180');
    await details.getByRole('button', { name: 'Save details' }).click();
    await expect(details.getByText('Details saved.')).toBeVisible();
    await page.goto(`/events/${eventId}`);
    await page.getByRole('button', { name: 'Publish', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Publish', exact: true })).toHaveCount(0);

    /* --- A typed list: one address, one line that is not ----------------- */
    await page.goto(`/events/${eventId}/edit`);
    const invite = page.getByTestId('meetup-invite');
    await invite.getByLabel('Names and emails').fill(`Ana Invitee <${ana}>\nnot-an-email`);
    await invite.getByRole('button', { name: 'Check the list' }).click();
    const preview = invite.getByTestId('meetup-invite-preview');
    await expect(preview.getByText(`Ana Invitee · ${ana}`)).toBeVisible();
    await expect(preview.getByText('Line 2 has no email.')).toBeVisible();

    const axe = await new AxeBuilder({ page })
      .include('[data-testid="meetup-invite"]')
      .disableRules(['color-contrast'])
      .analyze();
    expect(axe.violations.map((violation) => violation.id)).toEqual([]);

    await preview.getByRole('button', { name: 'Send 1 invitation' }).click();
    await expect(invite.getByTestId('meetup-invite-result')).toHaveText('1 invitation sent.');

    /* --- A CSV file -------------------------------------------------------- */
    await invite.getByLabel('Or a CSV or Excel (.xlsx) file').setInputFiles({
      name: 'guests.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from(`name,email,phone\nBen Invitee,${ben},+1 416 555 0100\n`, 'utf8'),
    });
    await invite.getByLabel('Names and emails').fill('');
    await invite.getByRole('button', { name: 'Check the list' }).click();
    await expect(
      invite.getByTestId('meetup-invite-preview').getByText(`Ben Invitee · ${ben}`),
    ).toBeVisible();
    await invite.getByRole('button', { name: 'Send 1 invitation' }).click();
    await expect(invite.getByTestId('meetup-invite-result')).toHaveText('1 invitation sent.');

    /* --- Ana follows the link in her mail, and answers --------------------- */
    const mail = await waitForMail(ana);
    const link = invitationPath(mail);
    const visitorContext = await browser.newContext({ extraHTTPHeaders: EDGE });
    const visitor = await visitorContext.newPage();
    await visitor.goto(link);
    await visitor.waitForURL(new RegExp(`/events/${eventId}$`, 'u'));
    expect(visitor.url()).not.toContain('t=');
    const card = visitor.getByTestId('meetup-rsvp');
    await card.getByRole('button', { name: 'Send my answer' }).click();
    await expect(card.getByTestId('meetup-rsvp-status')).toContainText('Going');

    /* --- The host: Ana Going, Ben Sent, Ben's link ------------------------- */
    await page.reload();
    const panel = page.getByTestId('meetup-guests-panel');
    const anaRow = panel.locator('li').filter({ hasText: 'Ana Invitee' });
    const benRow = panel.locator('li').filter({ hasText: 'Ben Invitee' });
    await expect(anaRow).toHaveAttribute('data-guest-status', 'going');
    await expect(benRow).toHaveAttribute('data-guest-status', 'sent');
    await benRow.getByRole('button', { name: 'Copy the invitation link for Ben Invitee' }).click();
    await expect(benRow.getByRole('textbox', { name: /invitation link/u })).toHaveValue(
      new RegExp(`/events/${eventId}/rsvp\\?t=[A-Za-z0-9_-]{43}$`, 'u'),
    );

    /* --- The share QR on the event page ------------------------------------ */
    await page.goto(`/events/${eventId}`);
    const qr = page.getByTestId('event-share-qr');
    await expect(qr.getByRole('img', { name: 'QR code of this event’s link' })).toBeVisible();
    const png = await page.request.get(`/api/events/${eventId}/qr.png`);
    expect(png.status()).toBe(200);
    expect(png.headers()['content-type']).toBe('image/png');
    const svg = await page.request.get(`/api/events/${eventId}/qr.svg`);
    expect(svg.headers()['content-type']).toBe('image/svg+xml');
    expect(await svg.text()).toMatch(/^<svg [^>]*viewBox=/u);

    await visitorContext.close();
    await olive.context.close();
  });
});
