/* oxlint-disable no-await-in-loop -- each loop drives ONE page in sequence. */
/**
 * Co-hosts of a Meetup Event, in two browsers (TASK-171 · `EVT-14`; PRD §12
 * q1268, q1271).
 *
 * The creator makes a Meetup from a card, asks a friend to co-host from the
 * picker, and the friend — signed in elsewhere — accepts on the event page,
 * then edits the details as an editor would. The friend gets none of the
 * creator's controls (the picker, Remove, the hand-over) but may stop
 * co-hosting. Before anything is sent, the creator hands "creator" to the
 * friend: the friend now manages co-hosts, and the old creator is a co-host
 * who keeps editing.
 *
 * ## What the fixtures do, and why
 *
 * The listing and its venue, the plan cells a Meetup needs (`allowEventCreation`)
 * and the one co-hosts need (`event.cohosts`, revoked after), `meetup_cohosts`,
 * `event_invitee_picker` and `friends_enabled` (each restored to what it was —
 * a fresh database starts with all three off), and the friendship. Every
 * context carries `cf-ipcountry: CA`, as `meetup-create-e2e.spec.ts` explains.
 */

import { AxeBuilder } from '@axe-core/playwright';
import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';

import { API_REQUIRED, apiIsUp, freshAccount, registerThroughForm } from './support/api';
import {
  allowEventCreation,
  befriend,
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

const PREFIX = 'p171cohost';
const EDGE = { 'cf-ipcountry': 'CA' } as const;
const FLAGS = ['meetup_cohosts', 'event_invitee_picker', 'friends_enabled'] as const;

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

function cohostsOf(page: Page) {
  return page.getByTestId('cohosts-form');
}

test.describe('Meetup co-hosts (TASK-171)', () => {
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
    await revokeConsumerCapability('event.cohosts');
    await cleanUpEvents(PREFIX);
    await cleanUp(PREFIX);
    await cleanUpAccounts(PREFIX);
  });

  test('ask a friend → they accept and edit → the creator hands over', async ({ browser }) => {
    test.setTimeout(360_000);
    const creator = await person(browser, 'Olive');
    const friend = await person(browser, 'Femi');
    await allowEventCreation(creator.userId, { dateMode: false });
    await grantConsumerCapability('event.cohosts', true, creator.userId);
    await grantConsumerCapability('event.cohosts', true, friend.userId);
    await befriend(creator.userId, friend.userId);

    /* --- The creator makes a Meetup and asks the friend --------------------- */
    const page = creator.page;
    await page.goto('/');
    await createMeetupFromCard(page, listing.productName);
    const title = `${PREFIX} supper ${Date.now().toString(36)}`;
    await page.getByLabel('Title').fill(title);
    await page.getByRole('button', { name: 'Continue' }).click();
    await page.waitForURL(/\/events\/[0-9a-f-]{36}\/edit$/u);
    const eventId = /\/events\/([0-9a-f-]{36})\/edit$/u.exec(page.url())?.[1] ?? '';
    expect(eventId).not.toBe('');

    const section = cohostsOf(page);
    await expect(section).toBeVisible();
    await expect(section.getByText('Nobody co-hosts this event yet.')).toBeVisible();
    const picker = section.getByTestId('cohost-picker');
    await picker.getByLabel('Find a friend or past guest').fill(friend.displayName.slice(0, 18));
    await picker.getByRole('button', { name: `Ask ${friend.displayName} to co-host` }).click();
    const listed = section.getByRole('list', { name: 'Co-hosts' });
    await expect(listed.getByText(friend.displayName)).toBeVisible();
    await expect(listed.getByText('Invited', { exact: true })).toBeVisible();
    // Asked: the search starts over, and they are no longer offered.
    await expect(picker.getByLabel('Find a friend or past guest')).toHaveValue('');
    await expect(
      picker.getByRole('button', { name: `Ask ${friend.displayName} to co-host` }),
    ).toHaveCount(0);

    const axe = await new AxeBuilder({ page })
      .include('[data-testid="cohosts-form"]')
      .disableRules(['color-contrast'])
      .analyze();
    expect(axe.violations.map((violation) => violation.id)).toEqual([]);

    /* --- The friend, elsewhere: sees the draft, accepts, edits ------------ */
    const other = friend.page;
    await other.goto(`/events/${eventId}`);
    const prompt = other.getByTestId('cohost-invitation');
    await expect(
      prompt.getByRole('heading', { name: `${creator.displayName} asked you to co-host` }),
    ).toBeVisible();
    await prompt.getByRole('button', { name: 'Accept' }).click();
    await expect(prompt).toHaveCount(0);

    await other.goto(`/events/${eventId}/edit`);
    const details = other.getByRole('form', { name: 'Event details' });
    const description = 'Co-hosted: bring a dish to share.';
    await details.getByLabel('Description').fill(description);
    await details.getByRole('button', { name: 'Save details' }).click();
    await expect(details.getByText('Details saved.')).toBeVisible();

    // A co-host has none of the creator's controls, and one way out.
    const theirs = cohostsOf(other);
    await expect(theirs.getByTestId('cohost-picker')).toHaveCount(0);
    await expect(theirs.getByRole('button', { name: /^(Remove|Withdraw|Make) /u })).toHaveCount(0);
    await expect(theirs.getByRole('button', { name: 'Stop co-hosting' })).toBeVisible();

    /* --- The creator sees the edit and the acceptance; hands over --------- */
    await page.reload();
    await expect(
      page.getByRole('form', { name: 'Event details' }).getByLabel('Description'),
    ).toHaveValue(description);
    await expect(
      cohostsOf(page).getByRole('list', { name: 'Co-hosts' }).getByText('Co-host', { exact: true }),
    ).toBeVisible();
    await cohostsOf(page)
      .getByRole('button', { name: `Make ${friend.displayName} the creator` })
      .click();
    // Now a co-host: still on the edit page, without the creator's controls.
    await expect(cohostsOf(page).getByRole('button', { name: 'Stop co-hosting' })).toBeVisible();
    await expect(cohostsOf(page).getByTestId('cohost-picker')).toHaveCount(0);

    await other.reload();
    const managed = cohostsOf(other);
    await expect(managed.getByTestId('cohost-picker')).toBeVisible();
    await expect(
      managed.getByRole('list', { name: 'Co-hosts' }).getByText(creator.displayName),
    ).toBeVisible();
    await expect(
      managed.getByRole('button', { name: `Remove ${creator.displayName} as a co-host` }),
    ).toBeVisible();

    await creator.context.close();
    await friend.context.close();
  });
});
