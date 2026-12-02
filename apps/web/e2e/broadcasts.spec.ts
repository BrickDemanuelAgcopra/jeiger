/**
 * **Organizer broadcasts, end to end in a browser** (P88d · TASK-088d;
 * `NOT-1`, `SOC-4`; feature map §32; over P88a's API).
 *
 * An organizer creates and publishes an event, two people say Going, and the
 * organizer broadcasts to them from `/events/:id/broadcasts`: the audience
 * picker shows the API's count, the send lands in the campaign list, the
 * fan-out (api-worker) addresses both, and one of them opens the
 * notification's deep link — which the organizer then sees as `opened`. A
 * custom segment of one is sent, the throttle refuses a third send with a
 * worded wait, the audience downloads as a CSV without addresses, and with the
 * flag switched off the composer goes and the history stays.
 *
 * Every assertion about a send is checked **against the tables** as well as
 * the screen (P83d: the screen is the thing under test).
 *
 * ## What it needs running
 *
 * `api-core`, and **`api-worker`** (`node … dist/worker.js` from `apps/api`)
 * for the fan-out — without it every broadcast stays `queued`, nobody is a
 * recipient, and the deep link is the same 404 a stranger gets.
 *
 * ## What the fixtures do by SQL
 *
 * The `organizer_broadcasts` flag (ships off), a subject limit of **2** so the
 * third send meets the throttle without sending three to real people, the
 * event-creation plan cells, and the two Going RSVPs — the RSVP flow is
 * P86c's spec, and planting them keeps this one about broadcasts.
 */

/* oxlint-disable no-await-in-loop -- every loop here drives ONE page in
   sequence; `Promise.all` would race two `goto`s against the same tab. */

import { readFile } from 'node:fs/promises';

import { AxeBuilder } from '@axe-core/playwright';
import { expect, test, type Browser, type Page } from '@playwright/test';

import { API_REQUIRED, apiIsUp, freshAccount, registerThroughForm } from './support/api';
import {
  allowEventCreation,
  broadcastRowsFor,
  cleanUpAccounts,
  cleanUpBroadcasts,
  cleanUpEvents,
  clearConfig,
  DATABASE_REQUIRED,
  databaseIsLocal,
  disableFlag,
  enableFlag,
  eventIdByTitle,
  plantRsvp,
  setConfig,
  userIdByDisplayName,
} from './support/fixtures';

const PREFIX = 'p88dcast';
const TITLE = `${PREFIX} Supper club`;

let eventId = '';
let organizerId = '';
let aliceId = '';
let bobId = '';
let firstBroadcastId = '';
let organizer: Page;
let alice: Page;
let bob: Page;
let stranger: Page;

function shown(page: Page, testId: string) {
  return page.getByTestId(testId).filter({ visible: true });
}

/**
 * Fill a composer field and confirm it holds the words, filling again if a
 * render wiped them. WebKit once showed the title empty at the send, so the
 * send is only ever pressed on a field that has been read back.
 */
async function typeInto(page: Page, testId: string, value: string): Promise<void> {
  const field = shown(page, testId);
  await expect(async () => {
    await field.fill(value);
    await expect(field).toHaveValue(value, { timeout: 1_000 });
  }).toPass({ timeout: 15_000 });
}

function notFoundHeading(page: Page) {
  return page.getByRole('heading', { name: 'Page not found' });
}

async function newPerson(browser: Browser): Promise<Page> {
  const context = await browser.newContext();
  return context.newPage();
}

async function signUp(page: Page): Promise<string> {
  const account = freshAccount();
  account.displayName = `${PREFIX} ${account.displayName}`;
  await registerThroughForm(page, account);
  return userIdByDisplayName(account.displayName);
}

const daysAhead = (days: number): string =>
  new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);

/** Reload until the fan-out has written what the worker was given. */
async function untilRecipients(broadcastId: string, count: number): Promise<void> {
  await expect
    .poll(
      async () =>
        (await broadcastRowsFor(eventId)).find((row) => row.id === broadcastId)?.recipients,
      { timeout: 60_000, message: 'is api-worker running? (node dist/worker.js)' },
    )
    .toBe(count);
}

test.describe('NOT-1 — organizer broadcasts about an event (P88d)', () => {
  // Generous: each send waits on the fan-out, and WebKit is the slower engine.
  test.describe.configure({ mode: 'serial', timeout: 120_000 });

  test.beforeAll(async ({ browser }) => {
    test.setTimeout(180_000);
    test.skip(!(await apiIsUp()), API_REQUIRED);
    test.skip(!(await databaseIsLocal()), DATABASE_REQUIRED);

    await cleanUpEvents(PREFIX);
    await cleanUpAccounts(PREFIX);
    await enableFlag('organizer_broadcasts');
    await setConfig('broadcast.subject_limit', { max: 2, windowHours: 24 });

    organizer = await newPerson(browser);
    alice = await newPerson(browser);
    bob = await newPerson(browser);
    stranger = await newPerson(browser);
    organizerId = await signUp(organizer);
    aliceId = await signUp(alice);
    bobId = await signUp(bob);
    await signUp(stranger);
    await allowEventCreation(organizerId, { dateMode: false });
  });

  test.afterAll(async () => {
    if (!(await databaseIsLocal())) return;
    await cleanUpBroadcasts(eventId === '' ? [] : [eventId]);
    await cleanUpEvents(PREFIX);
    await cleanUpAccounts(PREFIX);
    await disableFlag('organizer_broadcasts');
    await clearConfig('broadcast.subject_limit');
    for (const page of [organizer, alice, bob, stranger]) await page?.context().close();
  });

  test('an organizer publishes an event two people are going to', async () => {
    await organizer.goto('/events/new');
    // One kind or several, depending on this deployment's `can()` (P86c's note).
    const choice = organizer.getByRole('radio', { name: 'Event', exact: true });
    if ((await choice.count()) > 0) await choice.check();
    await organizer.getByLabel('Title').fill(TITLE);
    await organizer.getByRole('button', { name: 'Continue' }).click();
    await organizer.waitForURL(/\/events\/[0-9a-f-]+\/edit$/u);
    eventId = await eventIdByTitle(TITLE);

    await organizer.getByLabel('Date', { exact: true }).fill(daysAhead(3));
    await organizer.getByLabel('Start time').fill('19:00');
    await organizer.getByLabel('Duration (minutes)').fill('120');
    await organizer.getByRole('button', { name: 'Save details' }).click();
    await expect(organizer.getByText('Details saved.')).toBeVisible();
    await shown(organizer, 'publish-event').click();
    await organizer.waitForURL(new RegExp(`/events/${eventId}$`, 'u'));

    await plantRsvp(eventId, aliceId);
    await plantRsvp(eventId, bobId);
  });

  test('the composer counts Going from the API and sends to it', async () => {
    await organizer.goto(`/events/${eventId}`);
    await organizer.getByRole('link', { name: 'Broadcasts', exact: true }).click();
    await organizer.waitForURL(new RegExp(`/events/${eventId}/broadcasts$`, 'u'));

    await expect(shown(organizer, 'broadcast-count-going')).toHaveText('2 people');
    await expect(shown(organizer, 'broadcast-count-maybe')).toHaveText('0 people');
    await expect(shown(organizer, 'broadcast-limits')).toContainText('At most 2 broadcasts');

    // Maybe is empty, so the button says why rather than sending a 422.
    // The composer drawn (flag on) passes the WCAG 2.1 AA rules the sweeps use.
    const { violations: axe } = await new AxeBuilder({ page: organizer })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
      .disableRules(['color-contrast'])
      .analyze();
    expect(axe.map((violation) => violation.id)).toEqual([]);

    await shown(organizer, 'broadcast-audience-maybe').check();
    await expect(shown(organizer, 'broadcast-send')).toBeDisabled();
    await expect(shown(organizer, 'broadcast-empty')).toBeVisible();

    await shown(organizer, 'broadcast-audience-going').check();
    await typeInto(organizer, 'broadcast-title', 'Doors at seven');
    await typeInto(organizer, 'broadcast-body', 'Bring something to share.\nSee you there.');
    await shown(organizer, 'broadcast-send').click();

    await organizer.waitForURL(/\/broadcasts\?sent=[0-9a-f-]{36}$/u);
    await expect(shown(organizer, 'broadcast-sent')).toBeVisible();
    const row = shown(organizer, 'broadcast-campaign').first();
    await expect(row).toContainText('Doors at seven');
    firstBroadcastId = (await row.getAttribute('data-broadcast-id')) ?? '';
    expect(firstBroadcastId).toMatch(/^[0-9a-f-]{36}$/u);

    // Stored, and fanned out to exactly the two (the sender is not Going).
    const [stored] = await broadcastRowsFor(eventId);
    expect(stored).toMatchObject({ id: firstBroadcastId, audience: 'going' });
    await untilRecipients(firstBroadcastId, 2);

    await expect
      .poll(
        async () => {
          await organizer.reload();
          return shown(organizer, 'broadcast-campaign-notified').first().textContent();
        },
        { timeout: 30_000 },
      )
      .toBe('2');
  });

  test('a recipient opens the deep link, and the organizer sees it opened', async () => {
    await alice.goto(`/broadcasts/${firstBroadcastId}`);
    await expect(shown(alice, 'broadcast-heading')).toHaveText('Doors at seven');
    await expect(shown(alice, 'broadcast-text')).toHaveText(
      'Bring something to share.\nSee you there.',
    );
    await expect(shown(alice, 'broadcast-about')).toContainText(TITLE);
    const { violations: recipientAxe } = await new AxeBuilder({ page: alice })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
      .disableRules(['color-contrast'])
      .analyze();
    expect(recipientAxe.map((violation) => violation.id)).toEqual([]);
    await expect(shown(alice, 'broadcast-subject-link')).toHaveAttribute(
      'href',
      `/events/${eventId}`,
    );

    await expect
      .poll(async () => (await broadcastRowsFor(eventId))[0]?.opened, { timeout: 15_000 })
      .toBe(1);
    await organizer.reload();
    await expect(shown(organizer, 'broadcast-campaign-opened').first()).toHaveText('1');
  });

  test('somebody it was not sent to gets the page every missing broadcast gets', async () => {
    // Asserted on the page, not the status: a streamed render has sent its 200
    // before `notFound()` runs (the arrangement groups.spec.ts records).
    await stranger.goto(`/broadcasts/${firstBroadcastId}`);
    await expect(notFoundHeading(stranger)).toBeVisible();
    await expect(stranger.getByText('Doors at seven')).toHaveCount(0);
  });

  test('a signed-out visitor is sent to sign in and back', async ({ browser }) => {
    const visitor = await newPerson(browser);
    await visitor.goto(`/broadcasts/${firstBroadcastId}`);
    await visitor.waitForURL(/\/login\?next=/u);
    expect(new URL(visitor.url()).searchParams.get('next')).toBe(`/broadcasts/${firstBroadcastId}`);
    await visitor.context().close();
  });

  test('a custom segment reaches only the person picked', async () => {
    await organizer.goto(`/events/${eventId}/broadcasts`);
    await shown(organizer, 'broadcast-audience-custom').check();
    await expect(shown(organizer, 'broadcast-send')).toBeDisabled();
    await organizer.locator(`input[name="userIds"][value="${bobId}"]`).check();
    await expect(shown(organizer, 'broadcast-count-custom')).toHaveText('1 picked');
    await typeInto(organizer, 'broadcast-title', 'Just for you');
    await typeInto(organizer, 'broadcast-body', 'Can you bring the chairs?');
    await shown(organizer, 'broadcast-send').click();
    await organizer.waitForURL(/\/broadcasts\?sent=/u);

    const second = (await broadcastRowsFor(eventId))[1];
    expect(second?.audience).toBe('custom');
    await untilRecipients(second?.id ?? '', 1);

    // Alice was not picked, so her deep link to it is the stranger's not-found.
    await alice.goto(`/broadcasts/${second?.id ?? ''}`);
    await expect(notFoundHeading(alice)).toBeVisible();
    await bob.goto(`/broadcasts/${second?.id ?? ''}`);
    await expect(shown(bob, 'broadcast-heading')).toHaveText('Just for you');
  });

  test('the third send in the window is refused with a wait, and nothing is stored', async () => {
    await organizer.goto(`/events/${eventId}/broadcasts`);
    await shown(organizer, 'broadcast-audience-attendees').check();
    await typeInto(organizer, 'broadcast-title', 'One more thing');
    await typeInto(organizer, 'broadcast-body', 'Parking is round the back.');
    await shown(organizer, 'broadcast-send').click();

    const refusal = shown(organizer, 'broadcast-refusal');
    await expect(refusal).toContainText('These people have already had 2 broadcasts in 24 hours.');
    await expect(refusal).toContainText(
      /You can send again in (23 hours \d+ minutes?|24 hours)\./u,
    );
    // The words stay in the form for when the window opens.
    await expect(shown(organizer, 'broadcast-title')).toHaveValue('One more thing');
    expect(await broadcastRowsFor(eventId)).toHaveLength(2);
  });

  test('the audience downloads as a CSV with no addresses', async () => {
    await organizer.goto(`/events/${eventId}/broadcasts`);
    const [download] = await Promise.all([
      organizer.waitForEvent('download'),
      shown(organizer, 'broadcast-export-going').click(),
    ]);
    expect(download.suggestedFilename()).toBe(`event-${eventId}-going.csv`);
    const csv = await readFile((await download.path()) ?? '', 'utf8');
    const [header, ...rows] = csv.trim().split('\r\n');
    expect(header).toBe('"user_id","display_name","status","guests","responded_at","attendance"');
    expect(rows).toHaveLength(2);
    expect(csv).toContain(aliceId);
    expect(csv).toContain(bobId);
    expect(csv).not.toContain('@');
  });

  test('with the switch off the composer goes and the history stays', async () => {
    await disableFlag('organizer_broadcasts');
    await organizer.goto(`/events/${eventId}/broadcasts`);
    await expect(shown(organizer, 'broadcasts-off')).toBeVisible();
    await expect(shown(organizer, 'broadcast-composer')).toHaveCount(0);
    await expect(shown(organizer, 'broadcast-export-going')).toHaveCount(0);
    await expect(shown(organizer, 'broadcast-campaign')).toHaveCount(2);

    // What was sent can still be read by the people it was sent to.
    await alice.goto(`/broadcasts/${firstBroadcastId}`);
    await expect(shown(alice, 'broadcast-heading')).toHaveText('Doors at seven');
  });

  test('somebody who does not organize the event cannot reach its composer', async () => {
    await stranger.goto(`/events/${eventId}/broadcasts`);
    await expect(notFoundHeading(stranger)).toBeVisible();
    await expect(shown(stranger, 'broadcast-composer')).toHaveCount(0);
  });
});
