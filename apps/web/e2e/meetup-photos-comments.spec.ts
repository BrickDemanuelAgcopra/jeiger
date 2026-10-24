/* oxlint-disable no-await-in-loop -- each loop drives ONE page in sequence. */
/**
 * Photos and comments on a Meetup's page (TASK-175 · `EVT-16`; PRD §12
 * q1283, q1284).
 *
 *  1. The host makes and publishes a Meetup.
 *  2. A signed-in friend who has not answered cannot add a photo; once they
 *     answer Going, they can — the upload goes through the media pipeline and
 *     the album counts it once approved.
 *  3. The friend's comment shows; a comment with a prohibited term (set for
 *     the run) is refused with a sentence and never appears.
 *  4. The host switches "Guests may add photos" off; the friend's upload
 *     control is gone.
 *
 * Fixtures: the listing and venue, `allowEventCreation`, the two flags and
 * `moderation.prohibited_terms`, each restored to what it was.
 */

import { AxeBuilder } from '@axe-core/playwright';
import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';

import { API_REQUIRED, apiIsUp, freshAccount, registerThroughForm } from './support/api';
import {
  allowEventCreation,
  cleanUp,
  cleanUpAccounts,
  cleanUpEvents,
  clearConfig,
  clearFeedOrderCache,
  configValue,
  DATABASE_REQUIRED,
  databaseIsLocal,
  enableFlag,
  flagStateOf,
  makeVenue,
  restoreFlagState,
  seedListing,
  setConfig,
  userIdByDisplayName,
  type SeededListing,
} from './support/fixtures';

const PREFIX = 'p175pc';
const EDGE = { 'cf-ipcountry': 'CA' } as const;
const FLAGS = ['meetup_rsvp', 'meetup_guest_media'] as const;
const BANNED = `${PREFIX}banned`;
const TERMS = 'moderation.prohibited_terms';

let listing: SeededListing;
const flagsFound = new Map<string, string>();
let termsFound: unknown;

interface Person {
  readonly context: BrowserContext;
  readonly page: Page;
  readonly userId: string;
}

async function person(browser: Browser, first: string): Promise<Person> {
  const context = await browser.newContext({ extraHTTPHeaders: EDGE });
  const page = await context.newPage();
  const account = freshAccount();
  account.displayName = `${PREFIX} ${first} ${account.displayName}`;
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

/** A 96×96 PNG drawn by the browser — a real image the media pipeline will take. */
async function pngFrom(page: Page): Promise<Buffer> {
  const dataUrl = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 96;
    canvas.height = 96;
    const context = canvas.getContext('2d');
    if (context !== null) {
      context.fillStyle = '#e8590c';
      context.fillRect(0, 0, 96, 96);
      context.fillStyle = '#ffffff';
      context.fillRect(24, 24, 48, 48);
    }
    return canvas.toDataURL('image/png');
  });
  return Buffer.from(dataUrl.replace(/^data:image\/png;base64,/u, ''), 'base64');
}

test.describe('Meetup photos and comments (TASK-175)', () => {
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
    termsFound = await configValue(TERMS);
    await setConfig(TERMS, [BANNED]);
  });

  test.afterAll(async () => {
    if (!(await databaseIsLocal())) return;
    for (const [key, state] of flagsFound) await restoreFlagState(key, state);
    if (termsFound === undefined) await clearConfig(TERMS);
    else await setConfig(TERMS, termsFound);
    await cleanUpEvents(PREFIX);
    await cleanUp(PREFIX);
    await cleanUpAccounts(PREFIX);
  });

  test('a guest adds a photo once they answer, comments are screened, the host can stop uploads', async ({
    browser,
  }) => {
    test.setTimeout(420_000);
    const host = await person(browser, 'Olive');
    const friend = await person(browser, 'Femi');
    await allowEventCreation(host.userId, { dateMode: false });

    /* --- A published Meetup ------------------------------------------------ */
    const page = host.page;
    await page.goto('/');
    await createMeetupFromCard(page, listing.productName);
    await page.getByLabel('Title').fill(`${PREFIX} picnic ${Date.now().toString(36)}`);
    await page.getByRole('button', { name: 'Continue' }).click();
    await page.waitForURL(/\/events\/[0-9a-f-]{36}\/edit$/u);
    const eventId = /\/events\/([0-9a-f-]{36})\/edit$/u.exec(page.url())?.[1] ?? '';
    const details = page.getByRole('form', { name: 'Event details' });
    await details.getByLabel('Date').fill(daysAhead(9));
    await details.getByLabel('Start time').fill('12:00');
    await details.getByLabel('Time zone').selectOption('America/Toronto');
    await details.getByLabel('Duration (minutes)').fill('120');
    await details.getByRole('button', { name: 'Save details' }).click();
    await expect(details.getByText('Details saved.')).toBeVisible();
    await page.goto(`/events/${eventId}`);
    await page.getByRole('button', { name: 'Publish', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Publish', exact: true })).toHaveCount(0);

    /* --- The friend: no photos before answering, then Going ---------------- */
    const guest = friend.page;
    await guest.goto(`/events/${eventId}`);
    await expect(guest.getByLabel('Add a photo')).toHaveCount(0);
    const card = guest.getByTestId('meetup-rsvp');
    await card.getByRole('button', { name: 'Send my answer' }).click();
    await expect(card.getByTestId('meetup-rsvp-status')).toContainText('Going');
    await guest.reload();
    const upload = guest.getByLabel('Add a photo');
    await expect(upload).toBeVisible();
    await upload.setInputFiles({
      name: 'picnic.png',
      mimeType: 'image/png',
      buffer: await pngFrom(guest),
    });
    await expect(
      guest.getByText(/^(Added\.|Uploaded\. It appears once it has been checked\.)$/u),
    ).toBeVisible();
    await guest.reload();
    await expect(guest.getByText('1 photo').first()).toBeVisible();

    /* --- Comments: one shows, one with a prohibited term is refused -------- */
    const composer = guest.getByLabel('Add a comment');
    await composer.fill('Bringing lemonade!');
    await guest.getByRole('button', { name: 'Post comment' }).click();
    await expect(guest.getByText('Bringing lemonade!')).toBeVisible();
    await composer.fill(`that is ${BANNED} talk`);
    await guest.getByRole('button', { name: 'Post comment' }).click();
    await expect(
      guest.getByText('This comment can’t be posted here. Reword it and try again.'),
    ).toBeVisible();
    // Kept for rewording, never posted.
    await expect(composer).toHaveValue(`that is ${BANNED} talk`);
    await guest.reload();
    await expect(guest.getByText(`that is ${BANNED} talk`)).toHaveCount(0);

    const axe = await new AxeBuilder({ page: guest })
      .include('[data-testid="meetup-rsvp"]')
      .disableRules(['color-contrast'])
      .analyze();
    expect(axe.violations.map((violation) => violation.id)).toEqual([]);

    /* --- The host stops guest uploads ---------------------------------------- */
    await page.goto(`/events/${eventId}/edit`);
    const settings = page.getByRole('form', { name: 'RSVP settings' });
    const switchOff = settings.getByRole('checkbox', { name: 'Guests may add photos' });
    await expect(switchOff).toBeChecked();
    await switchOff.click();
    await settings.getByRole('button', { name: 'Save RSVP settings' }).click();
    await expect(settings.getByText('RSVP settings saved.')).toBeVisible();
    await guest.reload();
    await expect(guest.getByLabel('Add a photo')).toHaveCount(0);
    // The host still may.
    await page.goto(`/events/${eventId}`);
    await expect(page.getByLabel('Add a photo')).toBeVisible();

    await host.context.close();
    await friend.context.close();
  });
});
