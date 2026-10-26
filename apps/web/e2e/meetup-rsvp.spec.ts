/* oxlint-disable no-await-in-loop -- each loop drives ONE page in sequence. */
/**
 * A Meetup's RSVPs, end to end (TASK-173 · `RSVP-6`–`RSVP-9`, `EVT-20`; PRD
 * §12 q1262, q1274–q1276).
 *
 * Three people in three browsers:
 *
 *  1. the **host** makes a Meetup from a card, gives it a date and an address,
 *     sets one place with approval on, and publishes it on its share link;
 *  2. a **signed-in friend** answers Going — and waits for the hosts, holding
 *     the place, the address now theirs;
 *  3. a **visitor with no account** sees the city but not the street, gives a
 *     name and an email, reads the six-digit code **from the mail the worker
 *     delivered to Mailpit**, answers Going — and is first in line, the
 *     address still hidden;
 *  4. the host approves the friend and lets the visitor in over capacity;
 *  5. the visitor, in the same browser (their guest pass is the page's
 *     `HttpOnly` cookie), is Going and sees the address.
 *
 * axe on the visitor's card. Fixtures: the listing and venue,
 * `allowEventCreation`, and `meetup_rsvp` restored to what it was.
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
  makeVenue,
  restoreFlagState,
  seedListing,
  userIdByDisplayName,
  type SeededListing,
} from './support/fixtures';
import { MAILBOX_REQUIRED, mailboxIsUp, waitForMail } from './support/mailbox';

const PREFIX = 'p173rsvp';
const EDGE = { 'cf-ipcountry': 'CA' } as const;
const FLAGS = ['meetup_rsvp'] as const;
const STREET = '1 Queen St W, Toronto';

let listing: SeededListing;
const flagsFound = new Map<string, string>();

interface Person {
  readonly context: BrowserContext;
  readonly page: Page;
  readonly userId: string;
  readonly displayName: string;
}

async function person(browser: Browser, first: string): Promise<Person> {
  const context = await browser.newContext({ extraHTTPHeaders: EDGE });
  const page = await context.newPage();
  const account = freshAccount();
  account.displayName = `${PREFIX} ${first} ${account.displayName}`;
  await registerThroughForm(page, account);
  return {
    context,
    page,
    userId: await userIdByDisplayName(account.displayName),
    displayName: account.displayName,
  };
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

test.describe('Meetup RSVPs (TASK-173)', () => {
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
    await cleanUpEvents(PREFIX);
    await cleanUp(PREFIX);
    await cleanUpAccounts(PREFIX);
  });

  test('host, signed-in friend and visitor: approval, the waitlist, the code, the address', async ({
    browser,
  }) => {
    test.setTimeout(420_000);
    const host = await person(browser, 'Olive');
    const friend = await person(browser, 'Femi');
    await allowEventCreation(host.userId, { dateMode: false });

    /* --- The host: a Meetup with a date and an address --------------------- */
    const page = host.page;
    await page.goto('/');
    await createMeetupFromCard(page, listing.productName);
    const title = `${PREFIX} supper ${Date.now().toString(36)}`;
    await page.getByLabel('Title').fill(title);
    await page.getByRole('button', { name: 'Continue' }).click();
    await page.waitForURL(/\/events\/[0-9a-f-]{36}\/edit$/u);
    const eventId = /\/events\/([0-9a-f-]{36})\/edit$/u.exec(page.url())?.[1] ?? '';

    const details = page.getByRole('form', { name: 'Event details' });
    await details.getByLabel('Date').fill(daysAhead(10));
    await details.getByLabel('Start time').fill('19:00');
    await details.getByLabel('Time zone').selectOption('America/Toronto');
    await details.getByLabel('Duration (minutes)').fill('120');
    await details.getByLabel('Address').fill(STREET);
    await details.getByLabel('How to find us').fill('Blue door, ring twice.');
    await details.getByRole('button', { name: 'Save details' }).click();
    await expect(details.getByText('Details saved.')).toBeVisible();

    /* --- One place, approval on ------------------------------------------- */
    const settings = page.getByRole('form', { name: 'RSVP settings' });
    await settings.getByLabel('Capacity (blank: no limit)').fill('1');
    await settings.getByRole('checkbox', { name: 'Approve each guest yourself' }).click();
    await settings.getByRole('button', { name: 'Save RSVP settings' }).click();
    await expect(settings.getByText('RSVP settings saved.')).toBeVisible();
    // What was saved stays on screen (React 19's post-action reset showed
    // approval off again) and is what the page draws next time.
    const approval = settings.getByRole('checkbox', { name: 'Approve each guest yourself' });
    await expect(approval).toBeChecked();
    await page.reload();
    await expect(approval).toBeChecked();
    await expect(settings.getByLabel('Capacity (blank: no limit)')).toHaveValue('1');

    /* --- Published on its share link alone -------------------------------- */
    await page.goto(`/events/${eventId}`);
    await page.getByRole('button', { name: 'Publish', exact: true }).click();
    // Published: the Publish button is gone and the RSVP card is drawn.
    await expect(page.getByRole('button', { name: 'Publish', exact: true })).toHaveCount(0);
    await expect(page.getByTestId('meetup-rsvp')).toBeVisible();

    /* --- The signed-in friend: Going, waiting for the hosts ---------------- */
    await friend.page.goto(`/events/${eventId}`);
    const friendCard = friend.page.getByTestId('meetup-rsvp');
    await friendCard.getByRole('button', { name: 'Send my answer' }).click();
    await expect(friendCard.getByTestId('meetup-rsvp-status')).toContainText(
      'Waiting for the hosts',
    );
    await friend.page.reload();
    await expect(friend.page.getByText(STREET)).toBeVisible();

    /* --- The visitor: no account, an email code, the waitlist -------------- */
    const visitorContext = await browser.newContext({ extraHTTPHeaders: EDGE });
    const visitor = await visitorContext.newPage();
    await visitor.goto(`/events/${eventId}`);
    await expect(visitor.getByText(STREET)).toHaveCount(0);
    const card = visitor.getByTestId('meetup-rsvp');
    const email = `${PREFIX}-${Date.now().toString(36)}@example.com`;
    await card.getByLabel('Your name').fill(`${PREFIX} Vee`);
    await card.getByLabel('Your email').fill(email);
    await card.getByRole('button', { name: 'Email me a code' }).click();
    await expect(card.getByText(`We sent a code to ${email}.`)).toBeVisible();
    const mail = await waitForMail(email);
    const code = /\b(\d{6})\b/u.exec(mail.text)?.[1] ?? /\b(\d{6})\b/u.exec(mail.html)?.[1] ?? '';
    expect(code).toMatch(/^\d{6}$/u);
    await card.getByLabel('Six-digit code').fill(code);
    await card.getByRole('button', { name: 'Send my answer' }).click();
    await expect(card.getByTestId('meetup-rsvp-status')).toContainText('On the waitlist');
    await expect(card.getByTestId('meetup-rsvp-status')).toContainText('Number 1 in line');
    await expect(visitor.getByText(STREET)).toHaveCount(0);

    const axe = await new AxeBuilder({ page: visitor })
      .include('[data-testid="meetup-rsvp"]')
      .disableRules(['color-contrast'])
      .analyze();
    expect(axe.violations.map((violation) => violation.id)).toEqual([]);

    /* --- The host approves the friend and lets the visitor in -------------- */
    await page.goto(`/events/${eventId}/edit`);
    const panel = page.getByTestId('meetup-guests-panel');
    await panel.getByRole('button', { name: `Approve ${friend.displayName}` }).click();
    await expect(panel.locator('[data-guest-status="approved"]')).toHaveCount(1);
    await panel.getByRole('button', { name: `Let ${PREFIX} Vee in over capacity` }).click();
    await expect(panel.locator('[data-guest-status="approved"]')).toHaveCount(2);

    /* --- The visitor, in the same browser: Going, with the address --------- */
    await visitor.reload();
    await expect(visitor.getByTestId('meetup-rsvp-status')).toContainText('Going');
    await expect(visitor.getByText(STREET)).toBeVisible();

    await visitorContext.close();
    await host.context.close();
    await friend.context.close();
  });
});
