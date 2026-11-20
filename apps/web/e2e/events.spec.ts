/**
 * P52 acceptance: **product card → Date Event → RPS scheme hides inputs →
 * submit → state Sent; Meetup custom % error shown on the right row.**
 *
 * Against the real API, PostgreSQL, Redis, Cassandra and OpenSearch, through
 * the pages a person uses:
 *
 * 1. **Date Event** (PRD §7.1 steps 1–4). The masonry card's Create Event ▸
 *    Date Event makes the draft (`HOME-4`) and opens `/events/new` with the
 *    product as the Theme; the form creates the event; the organizer sets the
 *    date, searches venue-capable businesses and picks one (`EVT-4`), adds the
 *    invitee (`EVT-6`), chooses the Rock-Paper-Scissors Challenge — and the
 *    estimate, the override and the table disappear (`CS-2`) — and sends. The
 *    event page shows **Sent** (PDD §8.1).
 * 2. **Meetup Event** (PRD §7.2 steps 1–2). Two participants, Custom %, one row
 *    at 35%: the API's `not_in_steps` names that participant, and the message is
 *    in that row and not in the others; the total that is not 100% is under the
 *    table. Corrected, it saves.
 * 3. **A refused participant keeps what was typed** (TASK-130). A phone with
 *    no country code is refused beside the phone box; the name, the email and
 *    the phone are still in their boxes, and the same row with the number in
 *    international format — spaces and all — adds the person.
 * 4. **My events and the calendar** list what the organizer hosts, and the
 *    event pages have no axe violations and no CSP report.
 *
 * ## What the fixtures do by SQL, and why
 *
 * The listing, its venue flag and index document, the plan cells, the two
 * rollout flags and Date Mode (`support/fixtures.ts`, each documented there).
 * Each is an operator's or another prompt's decision; none is what this spec
 * is about.
 */

/* oxlint-disable no-await-in-loop -- the sweep navigates one page object route by route;
   `Promise.all` would race several `goto` calls against one tab (the a11y.spec arrangement). */

import { AxeBuilder } from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

import { API_REQUIRED, apiIsUp, freshAccount, registerThroughForm } from './support/api';
import { collectCspViolations, describeViolations } from './support/csp';
import {
  allowEventCreation,
  cleanUp,
  cleanUpAccounts,
  cleanUpEvents,
  clearFeedOrderCache,
  DATABASE_REQUIRED,
  databaseIsLocal,
  disableFlag,
  enableFlag,
  linkParticipantToAccount,
  makeVenue,
  participantIdByName,
  restoreDateEventMatchRule,
  seedListing,
  userIdByDisplayName,
  type SeededListing,
} from './support/fixtures';
import { pickFromCardOnceDecided } from './support/card-menu';

const PREFIX = 'p52events';

/**
 * A test id on the page the person is looking at. Next keeps the route they
 * navigated away from mounted and hidden (Cache Components preserves it for
 * back navigation), so the edit form's badge is still in the DOM beside the
 * event page's after the send redirects.
 */
function shown(page: Page, testId: string) {
  return page.getByTestId(testId).filter({ visible: true });
}

let listing: SeededListing;

/** A week from now, as the date input takes it. Far enough for any lead time. */
function nextWeek(): string {
  return new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10);
}

async function signUp(page: Page, dateMode: boolean): Promise<string> {
  const account = freshAccount();
  account.displayName = `${PREFIX} ${account.displayName}`;
  await registerThroughForm(page, account);
  const userId = await userIdByDisplayName(account.displayName);
  await allowEventCreation(userId, { dateMode });
  return userId;
}

/** The card's Create Event ▸ `kind` (q1290) on the seeded product, landing on the first step. */
async function createFromCard(
  page: Page,
  kind: 'Create Meetup Event' | 'Set Up a Date',
): Promise<void> {
  // TASK-180: the grants were just written; wait for them to be decided.
  await pickFromCardOnceDecided(page, listing.productName, kind);
  await page.waitForURL(/\/events\/new\?draft=/u);
}

async function continueToForm(page: Page, title: string): Promise<string> {
  await page.getByLabel('Title').fill(title);
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.waitForURL(/\/events\/[0-9a-f-]{36}\/edit$/u);
  const match = /\/events\/([0-9a-f-]{36})\/edit$/u.exec(page.url());
  return match?.[1] ?? '';
}

async function saveDetails(page: Page): Promise<void> {
  const details = page.getByRole('form', { name: 'Event details' });
  await details.getByLabel('Date').fill(nextWeek());
  await details.getByLabel('Start time').fill('19:00');
  await details.getByLabel('Duration (minutes)').fill('120');
  await details.getByLabel('Time zone').selectOption('Europe/London');
  await details.getByRole('button', { name: 'Save details' }).click();
  await expect(details.getByText('Details saved.')).toBeVisible();
}

async function addParticipant(page: Page, name: string, email: string): Promise<void> {
  const add = page.getByRole('form', { name: 'Add a participant' });
  await add.getByLabel('Name').fill(name);
  await add.getByLabel('Email').fill(email);
  await add.getByRole('button', { name: 'Add participant' }).click();
  await expect(
    page.getByRole('list', { name: 'Participants' }).getByText(name, { exact: true }),
  ).toBeVisible();
}

test.describe('event creation, the event page and my events (P52)', () => {
  test.describe.configure({ mode: 'serial' });

  test.beforeAll(async () => {
    // The index rebuild boots the indexer's module graph: about a minute locally.
    test.setTimeout(240_000);
    test.skip(!(await apiIsUp()), API_REQUIRED);
    test.skip(!(await databaseIsLocal()), DATABASE_REQUIRED);

    await cleanUpEvents(PREFIX);
    await cleanUp(PREFIX);
    listing = await seedListing({ prefix: PREFIX, open: true });
    await makeVenue(listing.businessId);
    await enableFlag('masonry_home_v2');
    await clearFeedOrderCache();
  });

  test.afterAll(async () => {
    if (!(await databaseIsLocal())) return;
    await cleanUpEvents(PREFIX);
    await cleanUp(PREFIX);
    await cleanUpAccounts(PREFIX);
    await disableFlag('date_events');
    await disableFlag('rps_challenge');
    await restoreDateEventMatchRule();
  });

  test('product card → Date Event → RPS Challenge hides the cost inputs → send → Sent', async ({
    page,
    browser,
  }) => {
    test.slow();
    test.setTimeout(180_000);
    await signUp(page, true);
    // P61: a challenge is played by two accounts, so the invitee has one.
    const inviteeContext = await browser.newContext();
    const invitee = freshAccount();
    invitee.displayName = `${PREFIX} ${invitee.displayName}`;
    await registerThroughForm(await inviteeContext.newPage(), invitee);
    const inviteeUserId = await userIdByDisplayName(invitee.displayName);
    await inviteeContext.close();

    /* --- HOME-4: the card opens the form with the product as the Theme --- */
    await createFromCard(page, 'Set Up a Date');
    await expect(shown(page, 'draft-theme')).toContainText(listing.productName);
    await expect(shown(page, 'event-kind')).toHaveText('Date Event');
    const eventId = await continueToForm(page, `${PREFIX} dinner`);
    await expect(shown(page, 'event-theme')).toContainText(listing.productName);

    /* --- EVT-3: date, start, duration, zone --------------------------------- */
    await saveDetails(page);

    /* --- EVT-4: search venue-capable businesses and pick one -------------- */
    await page.getByLabel('Search venues').fill(listing.name);
    await page.getByRole('button', { name: 'Search', exact: true }).first().click();
    const results = page.getByRole('list', { name: 'Venues' });
    await expect(results.getByText(listing.name)).toBeVisible();
    // The slot is set, so the result carries P44's availability hint.
    await expect(
      results.getByText(/available|stated|hours|room|notice|ahead|passed|Closed/u),
    ).toBeVisible();
    await results.getByRole('button', { name: `Choose ${listing.name} as the venue` }).click();
    await expect(shown(page, 'event-venue')).toHaveText(listing.name);

    /* --- EVT-6: the invitee — a Date Event is two people ------------------- */
    await addParticipant(page, 'Riley', `p52-riley-${Date.now()}@example.test`);
    await expect(page.getByRole('form', { name: 'Add a participant' })).toHaveCount(0);
    // The form takes a name and an address; no identity port links an address to
    // an account yet (PRD §12 q247), so the spec makes that link (q348).
    await linkParticipantToAccount(await participantIdByName(eventId, 'Riley'), inviteeUserId);

    /* --- CS-2: the RPS Challenge hides the other cost inputs --------------- */
    const costShare = page.getByRole('form', { name: 'Cost sharing' });
    const scheme = costShare.getByLabel('How is the cost shared?');
    await scheme.selectOption({ label: '50-50' });
    await expect(costShare.getByTestId('cost-estimate')).toBeVisible();
    await expect(costShare.getByTestId('cost-other')).toBeVisible();
    await expect(costShare.getByTestId('apportionment-table')).toBeVisible();

    await scheme.selectOption({ label: 'Rock-Paper-Scissors Challenge' });
    await expect(costShare.getByTestId('rps-notice')).toBeVisible();
    await expect(costShare.getByTestId('cost-estimate')).toHaveCount(0);
    await expect(costShare.getByTestId('cost-other')).toHaveCount(0);
    await expect(costShare.getByTestId('apportionment-table')).toHaveCount(0);
    await costShare.getByRole('button', { name: 'Save cost sharing' }).click();
    await expect(costShare.getByText('Cost sharing saved.')).toBeVisible();
    // Still hidden once saved and re-rendered from the server's view.
    await expect(shown(page, 'apportionment-table')).toHaveCount(0);

    /* --- CS-4, CS-7: submit → Sent ------------------------------------------ */
    const send = page.getByRole('form', { name: 'Send invitations' });
    await expect(send.getByTestId('send-missing')).toHaveCount(0);
    await send.getByRole('button', { name: 'Send invitations' }).click();
    await page.waitForURL(new RegExp(`/events/${eventId}$`, 'u'));
    await expect(shown(page, 'event-state')).toHaveText('Sent');
    await expect(shown(page, 'event-theme')).toContainText(listing.productName);
    await expect(shown(page, 'event-venue')).toHaveText(listing.name);

    /* --- The terms are the negotiation's now ------------------------------- */
    await page.goto(`/events/${eventId}/edit`);
    await expect(shown(page, 'event-state')).toHaveText('Sent');
    await expect(page.getByRole('form', { name: 'Send invitations' })).toHaveCount(0);
    await expect(page.getByRole('form', { name: 'Add a participant' })).toHaveCount(0);
  });

  test('Meetup Event: a custom share outside the steps is refused on its own row', async ({
    page,
  }) => {
    test.setTimeout(180_000);
    await signUp(page, false);

    await createFromCard(page, 'Create Meetup Event');
    await continueToForm(page, `${PREFIX} supper club`);

    await addParticipant(page, 'Sam', `p52-sam-${Date.now()}@example.test`);
    await addParticipant(page, 'Alex', `p52-alex-${Date.now()}@example.test`);

    const costShare = page.getByRole('form', { name: 'Cost sharing' });
    await costShare.getByLabel('How is the cost shared?').selectOption({ label: 'Custom %' });
    // The table has a row per person already: the organizer and both participants.
    await expect(costShare.getByLabel("Alex's share in percent")).toBeVisible();

    await costShare.getByLabel("Organizer's share in percent").fill('40');
    await costShare.getByLabel("Sam's share in percent").fill('35');
    await costShare.getByLabel("Alex's share in percent").fill('30');
    await costShare.getByRole('button', { name: 'Save cost sharing' }).click();

    const samRow = costShare.getByRole('row', { name: /Sam/u });
    const alexRow = costShare.getByRole('row', { name: /Alex/u });
    const organizerRow = costShare.getByRole('row', { name: /^Organizer/u });
    await expect(samRow.getByRole('alert')).toContainText('A share must be one of');
    await expect(samRow.getByRole('spinbutton')).toHaveAttribute('aria-invalid', 'true');
    await expect(alexRow.getByRole('alert')).toHaveCount(0);
    await expect(organizerRow.getByRole('alert')).toHaveCount(0);
    await expect(costShare.getByTestId('share-errors')).toContainText('105%');

    await costShare.getByLabel("Sam's share in percent").fill('30');
    await costShare.getByRole('button', { name: 'Save cost sharing' }).click();
    await expect(costShare.getByText('Cost sharing saved.')).toBeVisible();
    // The share rows and the total are clean. Since TASK-230 the Other costs box may still say
    // what "may this be sent" needs (an estimate line with no usable price), which is not a share.
    await expect(costShare.getByRole('table').getByRole('alert')).toHaveCount(0);
    await expect(costShare.getByTestId('share-errors')).toHaveCount(0);
    await expect(costShare.getByTestId('share-sum')).toHaveText('100%');
  });

  test('a refused participant keeps every box as typed, and the corrected row adds them (TASK-130)', async ({
    page,
  }) => {
    test.setTimeout(180_000);
    await signUp(page, false);

    await createFromCard(page, 'Create Meetup Event');
    await continueToForm(page, `${PREFIX} refused row`);

    const add = page.getByRole('form', { name: 'Add a participant' });
    const name = add.getByLabel('Name', { exact: true });
    const email = add.getByLabel('Email', { exact: true });
    const phone = add.getByLabel('Phone', { exact: true });
    const address = `p52-jo-${Date.now()}@example.test`;
    // TASK-133: the country is chosen, never assumed from where the test runs.
    // A UK-style number is not a valid United States one, so it is refused.
    await add.getByLabel('Phone country').selectOption('US');
    // Every fill is read back first: WebKit can leave a box empty after `fill()` (P88d).
    await expect(async () => {
      await name.fill('Jo');
      await email.fill(address);
      await phone.fill('07700 900123');
      await expect(name).toHaveValue('Jo');
      await expect(email).toHaveValue(address);
      await expect(phone).toHaveValue('07700 900123');
    }).toPass();
    await add.getByRole('button', { name: 'Add participant' }).click();

    await expect(phone).toHaveAccessibleDescription(
      'Check the number for the country chosen, or start it with + and the country code.',
    );
    await expect(phone).toHaveAttribute('aria-invalid', 'true');
    await expect(add.getByRole('alert').filter({ hasText: 'could not be added' })).toBeVisible();
    await expect(name).toHaveValue('Jo');
    await expect(email).toHaveValue(address);
    await expect(phone).toHaveValue('07700 900123');
    await expect(page.getByRole('list', { name: 'Participants' })).toHaveCount(0);

    await expect(async () => {
      await phone.fill('+44 7700 900123');
      await expect(phone).toHaveValue('+44 7700 900123');
    }).toPass();
    await add.getByRole('button', { name: 'Add participant' }).click();
    const list = page.getByRole('list', { name: 'Participants' });
    await expect(list.getByText('Jo', { exact: true })).toBeVisible();
    await expect(list.getByText(`${address} · +447700900123`)).toBeVisible();
    await expect(name).toHaveValue('');
    await expect(phone).toHaveValue('');
  });

  test.describe('a browser in the Philippines with no country header (TASK-133)', () => {
    // Accept-Language `en-PH`. Nothing sends a country header, as on prod: the
    // default must come from step 4 of the chain (the account has no country
    // and no phone), and the picker is never touched.
    test.use({ locale: 'en-PH' });

    test('defaults the phone country to PH, stores a number dialled at home in international form, and remembers the pick', async ({
      page,
    }) => {
      test.setTimeout(180_000);
      await signUp(page, false);

      await createFromCard(page, 'Create Meetup Event');
      await continueToForm(page, `${PREFIX} phone country`);

      const add = page.getByRole('form', { name: 'Add a participant' });
      const name = add.getByLabel('Name', { exact: true });
      const phone = add.getByLabel('Phone', { exact: true });
      const country = add.getByLabel('Phone country');
      await expect(country).toHaveValue('PH');
      await expect(add.getByTestId('phone-country')).toHaveAttribute(
        'data-default-step',
        'language',
      );

      /* Not a Philippine number: refused beside the box, every box kept. */
      await expect(async () => {
        await name.fill('Ana');
        await phone.fill('0917 12');
        await expect(name).toHaveValue('Ana');
        await expect(phone).toHaveValue('0917 12');
      }).toPass();
      await add.getByRole('button', { name: 'Add participant' }).click();
      await expect(phone).toHaveAccessibleDescription(
        'Check the number for the country chosen, or start it with + and the country code.',
      );
      await expect(name).toHaveValue('Ana');
      await expect(phone).toHaveValue('0917 12');
      await expect(country).toHaveValue('PH');

      /* The whole number, as it is dialled in the Philippines. */
      await expect(async () => {
        await phone.fill('0917 123 4567');
        await expect(phone).toHaveValue('0917 123 4567');
      }).toPass();
      await add.getByRole('button', { name: 'Add participant' }).click();
      const list = page.getByRole('list', { name: 'Participants' });
      await expect(list.getByText('Ana', { exact: true })).toBeVisible();
      await expect(list.getByText('+639171234567')).toBeVisible();
      await expect(phone).toHaveValue('');

      /* The host's pick is kept: the next visit starts on it, from the cookie. */
      await page.reload();
      await expect(add.getByTestId('phone-country')).toHaveAttribute(
        'data-default-step',
        'remembered',
      );
      await expect(country).toHaveValue('PH');
    });
  });

  test('a new event keeps the time zone its organizer chose across two saves (TASK-124)', async ({
    page,
  }) => {
    // Found walking the Meetup journey on a prod-like database: after the first
    // "Save details" the select showed the list's first zone, and the second
    // save stored it, moving the start by the zones' difference.
    test.setTimeout(180_000);
    await signUp(page, false);

    await createFromCard(page, 'Create Meetup Event');
    await continueToForm(page, `${PREFIX} time zone`);

    const details = page.getByRole('form', { name: 'Event details' });
    await details.getByLabel('Date').fill('2026-11-21');
    await details.getByLabel('Start time').fill('19:00');
    await details.getByLabel('Duration (minutes)').fill('120');
    await details.getByLabel('Time zone').selectOption('America/New_York');
    await details.getByRole('button', { name: 'Save details' }).click();
    await expect(details.getByText('Details saved.')).toBeVisible();
    await expect(details.getByLabel('Time zone')).toHaveValue('America/New_York');

    await details.getByLabel('Duration (minutes)').fill('90');
    await details.getByRole('button', { name: 'Save details' }).click();
    await expect(details.getByLabel('Duration (minutes)')).toHaveValue('90');

    await page.reload();
    const stored = page.getByRole('form', { name: 'Event details' });
    await expect(stored.getByLabel('Time zone')).toHaveValue('America/New_York');
    await expect(stored.getByLabel('Start time')).toHaveValue('19:00');
    await expect(stored.getByLabel('Duration (minutes)')).toHaveValue('90');
  });

  test('my events and the calendar list what the organizer hosts; pages are axe- and CSP-clean', async ({
    page,
    context,
  }) => {
    test.setTimeout(180_000);
    await signUp(page, false);

    await createFromCard(page, 'Create Meetup Event');
    const eventId = await continueToForm(page, `${PREFIX} calendar check`);
    await saveDetails(page);

    await page.goto('/events?list=hosting');
    await expect(shown(page, 'my-events')).toContainText(`${PREFIX} calendar check`);

    const month = nextWeek().slice(0, 7);
    await page.goto(`/events/calendar?month=${month}`);
    await expect(shown(page, 'month-grid')).toContainText(`${PREFIX} calendar check`);

    // A page of its own for the sweep, so the collector hears only the event
    // routes — not the home feed the card menu was opened on (see docs/tasks/completed/).
    const sweep = await context.newPage();
    const violations = await collectCspViolations(sweep);
    for (const route of [
      `/events/${eventId}`,
      `/events/${eventId}/edit`,
      '/events/new',
      '/events?list=hosting',
      `/events/calendar?month=${month}`,
    ]) {
      await sweep.goto(route, { waitUntil: 'networkidle' });
      await expect(sweep.locator('h1').filter({ visible: true })).toHaveCount(1);
      const { violations: axe } = await new AxeBuilder({ page: sweep })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
        .disableRules(['color-contrast'])
        .analyze();
      expect(
        axe.map(
          (violation) => `${violation.id}: ${violation.nodes.map((node) => node.html).join(' | ')}`,
        ),
        route,
      ).toEqual([]);
    }
    expect(violations, describeViolations('/events/*', violations)).toEqual([]);
  });

  test('a visitor is shown nothing of a draft, and is sent to sign in for its form', async ({
    page,
    browser,
  }) => {
    test.setTimeout(180_000);
    await signUp(page, false);
    await createFromCard(page, 'Create Meetup Event');
    const eventId = await continueToForm(page, `${PREFIX} open house`);
    await saveDetails(page);

    // A draft is not public: a stranger gets the not-found page.
    const visitor = await browser.newContext();
    const stranger = await visitor.newPage();
    // Asserted on the page, not the status: a streamed render has sent its 200
    // before `notFound()` runs (the arrangement groups.spec.ts records).
    await stranger.goto(`/events/${eventId}`);
    await expect(stranger.getByRole('heading', { name: 'Page not found' })).toBeVisible();

    // The edit form is an account's own: a visitor is sent to sign in.
    await stranger.goto(`/events/${eventId}/edit`);
    await expect(stranger).toHaveURL(/\/login\?next=/u);
    await visitor.close();
  });
});
