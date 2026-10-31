/* oxlint-disable no-await-in-loop -- flags are read and set one at a time, in order. */
/**
 * Checking in a Meetup's guests on the day, end to end (TASK-223 · `RSVP-3`
 * for `event_guests`; PRD §12 q1343).
 *
 * Two people in two browsers:
 *
 *  1. the **host** makes a Meetup from a card starting in half an hour (so the
 *     door is open now), and publishes it;
 *  2. a **signed-in friend** answers Going and asks for their code for the
 *     door — the QR and the typed code under it;
 *  3. the host types that code into the guest list's scanner: checked in; the
 *     same code again says "already" and changes nothing; the row shows the
 *     time, and Undo puts the guest back.
 *
 * axe on the friend's code. Fixtures: the listing and venue,
 * `allowEventCreation`, and `meetup_rsvp` / `qr_checkin` restored to what they
 * were.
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

const PREFIX = 'p223door';
const EDGE = { 'cf-ipcountry': 'CA' } as const;
const FLAGS = ['meetup_rsvp', 'qr_checkin'] as const;
const ZONE = 'America/Toronto';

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

/** Half an hour from now, as the date and time boxes take it in `ZONE`. */
function soonInZone(): { date: string; time: string } {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date(Date.now() + 30 * 60_000));
  const part = (type: string): string => parts.find((item) => item.type === type)?.value ?? '';
  return {
    date: `${part('year')}-${part('month')}-${part('day')}`,
    time: `${part('hour')}:${part('minute')}`,
  };
}

test.describe('Checking in a Meetup’s guests (TASK-223)', () => {
  test.describe.configure({ mode: 'serial' });

  test.beforeAll(async () => {
    test.skip(!(await apiIsUp()), API_REQUIRED);
    test.skip(!(await databaseIsLocal()), DATABASE_REQUIRED);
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

  test('a Going friend shows their code; the host scans it, once, and can undo', async ({
    browser,
  }) => {
    test.setTimeout(300_000);
    const host = await person(browser, 'Olive');
    const friend = await person(browser, 'Femi');
    await allowEventCreation(host.userId, { dateMode: false });

    /* --- The host: a Meetup starting in half an hour ---------------------- */
    const page = host.page;
    await page.goto('/');
    await createMeetupFromCard(page, listing.productName);
    await page.getByLabel('Title').fill(`${PREFIX} picnic ${Date.now().toString(36)}`);
    await page.getByRole('button', { name: 'Continue' }).click();
    await page.waitForURL(/\/events\/[0-9a-f-]{36}\/edit$/u);
    const eventId = /\/events\/([0-9a-f-]{36})\/edit$/u.exec(page.url())?.[1] ?? '';

    const soon = soonInZone();
    const details = page.getByRole('form', { name: 'Event details' });
    await details.getByLabel('Date').fill(soon.date);
    await details.getByLabel('Start time').fill(soon.time);
    await details.getByLabel('Time zone').selectOption(ZONE);
    await details.getByLabel('Duration (minutes)').fill('120');
    await details.getByLabel('Address').fill('Trinity Bellwoods Park, Toronto');
    await details.getByRole('button', { name: 'Save details' }).click();
    await expect(details.getByText('Details saved.')).toBeVisible();

    await page.goto(`/events/${eventId}`);
    await page.getByRole('button', { name: 'Publish', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Publish', exact: true })).toHaveCount(0);
    await expect(page.getByTestId('meetup-rsvp')).toBeVisible();

    /* --- The friend: Going, then their code ------------------------------- */
    await friend.page.goto(`/events/${eventId}`);
    const card = friend.page.getByTestId('meetup-rsvp');
    await card.getByRole('button', { name: 'Send my answer' }).click();
    await expect(card.getByTestId('meetup-rsvp-status')).toContainText('Going');
    await friend.page.reload();
    await card.getByTestId('meetup-mint-code').click();
    await expect(card.getByTestId('attendee-qr')).toBeVisible();
    const token = (await card.getByTestId('meetup-attendee-token').textContent())?.trim() ?? '';
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/u);

    const axe = await new AxeBuilder({ page: friend.page })
      .include('[data-testid="meetup-attendee-code"]')
      .disableRules(['color-contrast'])
      .analyze();
    expect(axe.violations.map((violation) => violation.id)).toEqual([]);

    /* --- The host at the door: scan, scan again, undo ---------------------- */
    await page.goto(`/events/${eventId}/edit`);
    const panel = page.getByTestId('meetup-guests-panel');
    const field = panel.getByTestId('meetup-scan-token');
    await field.fill(token);
    await expect(field).toHaveValue(token);
    await panel.getByTestId('meetup-scan-submit').click();
    await expect(panel.getByTestId('meetup-scan-result')).toHaveText(
      `${friend.displayName} is checked in.`,
    );
    await expect(panel.getByTestId('meetup-guest-checked-in')).toHaveCount(1);

    await field.fill(token);
    await expect(field).toHaveValue(token);
    await panel.getByTestId('meetup-scan-submit').click();
    await expect(panel.getByTestId('meetup-scan-result')).toHaveText(
      `${friend.displayName} was already checked in.`,
    );

    await panel.getByRole('button', { name: `Undo the check-in of ${friend.displayName}` }).click();
    await expect(panel.getByTestId('meetup-guest-checked-in')).toHaveCount(0);
    await expect(
      panel.getByRole('button', { name: `Check in ${friend.displayName}`, exact: true }),
    ).toBeVisible();

    await host.context.close();
    await friend.context.close();
  });
});
