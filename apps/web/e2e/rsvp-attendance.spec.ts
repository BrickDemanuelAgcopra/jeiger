/**
 * **The queue and the door, end to end** (P86c · TASK-086c; `RSVP-2`,
 * `RSVP-3`; PDD §18; ADR-103).
 *
 * TASK-086c's acceptance, walked in a browser against the real API,
 * PostgreSQL, Redis and Cassandra:
 *
 * > fill an event → join the queue → cancel → claim; scan a code inside and
 * > outside the window.
 *
 * ## What building the spec found, before it ever ran
 *
 * **Three** things the API had been waiting for since P43 and P56, that no
 * page had ever drawn — each of which on its own made every one of
 * `RSVP-1`..`RSVP-4` unreachable from a browser:
 *
 * 1. **No surface could create an event that takes RSVPs.** `/events/new`
 *    offered `meetup` and `date`, built from `EVENT_DRAFT_FEATURE_KEYS` — and
 *    `eventTypeTakesRsvps` excludes exactly those two, because a cost share
 *    already asks "are you in". The list now comes from `EVENT_TYPE_RULES`,
 *    which is what the API gates on.
 * 2. **A kind with no cost share could not be published.** `SendPanel` is the
 *    cost-share kinds' and publishes as the first half of sending
 *    invitations; nothing else called `POST …/publish`. So such an event was a
 *    draft for ever, and a draft has no RSVP, no queue, no door and no ticket.
 * 3. **`PUT /events/:id/rsvp-settings` had no caller**, so `waitlist_enabled`
 *    — which ships `false` — could only be turned on with `psql`.
 *
 * All three are controls now, and this spec presses them. That is the "run the
 * flow in a browser" rule (P81b, P82b, P83d, P85f) finding its fifth instance,
 * and no gate would have caught any of it: every half typechecked, and every
 * API had passing tests.
 *
 * The kind walked here is `standard` — the one `eventTypeTakesRsvps` admits
 * that also has no rollout flag, so nothing but a plan cell stands in the way.
 *
 * ## What the fixtures do by SQL, and why
 *
 * - **The two flags**, because both ship off (`event_waitlist`, `qr_checkin`)
 *   and turning a platform capability on is an administrator's decision.
 * - **The plan cells**, as every event spec does.
 * - **The event's start.** The scanner window is `checkInWindow` measured from
 *   the event's **end** (PRD §12 q637), and both offsets are config rows.
 *   Moving the event is the only way to stand on either side of it without
 *   changing a rule for every other event in the database — and it is what an
 *   organizer rescheduling does anyway.
 */

/* oxlint-disable no-await-in-loop -- every loop here drives ONE page in
   sequence; `Promise.all` would race two `goto`s against the same tab. The
   same reason `meetup-journey.spec.ts` gives. */

import { expect, test, type Browser, type Page } from '@playwright/test';

import { API_REQUIRED, apiIsUp, freshAccount, registerThroughForm } from './support/api';
import {
  allowEventCreation,
  attendanceOf,
  cleanUpAccounts,
  cleanUpEvents,
  DATABASE_REQUIRED,
  databaseIsLocal,
  disableFlag,
  enableFlag,
  eventIdByTitle,
  moveEventStart,
  userIdByDisplayName,
  waitlistEntryOf,
} from './support/fixtures';

const PREFIX = 'p86queue';
const TITLE = `${PREFIX} A night at the hall`;

let eventId = '';
let organizerId = '';
let guestId = '';
/** The guest's current code. Minted by pressing for it, never by a read. */
let code = '';
let organizer: Page;
let guest: Page;

/** A test id on the page the person is looking at (P52's note about Next). */
function shown(page: Page, testId: string) {
  return page.getByTestId(testId).filter({ visible: true });
}

/**
 * Type a code into the door's field and confirm it holds it. WebKit can leave
 * a controlled input empty after `fill()`, and the field is required, so the
 * scan was silently never submitted (TASK-096; `broadcasts.spec.ts`'s rule).
 */
async function typeCode(page: Page, value: string): Promise<void> {
  const field = shown(page, 'scan-token');
  await expect(async () => {
    await field.fill(value);
    await expect(field).toHaveValue(value, { timeout: 1_000 });
  }).toPass({ timeout: 15_000 });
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

const minutesFromNow = (minutes: number): Date => new Date(Date.now() + minutes * 60_000);

const daysAhead = (days: number): string =>
  new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);

test.describe('RSVP-2 and RSVP-3 — the queue and the door (P86c)', () => {
  // Each step drives two people across two pages. In WebKit one of them took
  // 34 s with every action succeeding (a 4.8 s fill, a 7.5 s click), so the
  // default 30 s was a limit on the engine rather than on the product (TASK-096).
  test.describe.configure({ mode: 'serial', timeout: 90_000 });

  test.beforeAll(async ({ browser }) => {
    test.setTimeout(180_000);
    test.skip(!(await apiIsUp()), API_REQUIRED);
    test.skip(!(await databaseIsLocal()), DATABASE_REQUIRED);

    await cleanUpEvents(PREFIX);
    await cleanUpAccounts(PREFIX);
    // Both ship off: a platform capability is an administrator's decision.
    await enableFlag('event_waitlist');
    await enableFlag('qr_checkin');

    organizer = await newPerson(browser);
    guest = await newPerson(browser);
    organizerId = await signUp(organizer);
    guestId = await signUp(guest);
    await allowEventCreation(organizerId, { dateMode: false });
  });

  test.afterAll(async () => {
    if (!(await databaseIsLocal())) return;
    await cleanUpEvents(PREFIX);
    await cleanUpAccounts(PREFIX);
    await disableFlag('event_waitlist');
    await disableFlag('qr_checkin');
    await organizer?.context().close();
    await guest?.context().close();
  });

  test('an organizer creates an event that takes RSVPs, and publishes it', async () => {
    await organizer.goto('/events/new');

    /*
     * `standard` — the kind `eventTypeTakesRsvps` admits, and one this form did
     * not offer at all until P86c.
     *
     * The form draws radios only where `can()` allows more than one kind, and
     * states the single one otherwise. Which branch shows depends on the
     * deployment: locally `meetup` is refused by P57's `geo_feature_rules`
     * pilot row (no country from the edge) and `date` needs Date Mode, so
     * there is exactly one. Both branches are driven, because a spec that
     * assumed either would be asserting about this machine.
     */
    const choice = organizer.getByRole('radio', { name: 'Event', exact: true });
    if ((await choice.count()) > 0) await choice.check();
    else await expect(shown(organizer, 'event-kind')).toHaveText('Event');

    await organizer.getByLabel('Title').fill(TITLE);
    await organizer.getByRole('button', { name: 'Continue' }).click();
    await organizer.waitForURL(/\/events\/[0-9a-f-]+\/edit$/u);

    eventId = await eventIdByTitle(TITLE);

    /*
     * A publishable event needs a title, a start, a duration and a time zone —
     * the API's own readiness rule, which the Publish button reports rather
     * than predicts. Filled through the form, because that is how an organizer
     * does it; the start is moved by SQL later, to stand on either side of the
     * door's window without changing a config row.
     */
    await organizer.getByLabel('Date', { exact: true }).fill(daysAhead(1));
    await organizer.getByLabel('Start time').fill('19:00');
    await organizer.getByLabel('Duration (minutes)').fill('120');
    /*
     * The time zone is left alone. It is a `<select>` over
     * `Intl.supportedValuesOf('timeZone')` — which has no bare `UTC` entry —
     * and it already defaults to the request's own zone, so an event created
     * here has one without anybody choosing.
     */
    await organizer.getByRole('button', { name: 'Save details' }).click();
    await expect(organizer.getByText('Details saved.')).toBeVisible();

    // The control that did not exist until P86c. Without it a `standard` event
    // is a draft for ever and nothing below is reachable.
    await shown(organizer, 'publish-event').click();
    await organizer.waitForURL(new RegExp(`/events/${eventId}$`, 'u'));

    // The door's window is measured from the event's *end*; ten hours out
    // leaves it shut until the test that opens it.
    await moveEventStart(eventId, minutesFromNow(600));
  });

  test('the organizer opens RSVPs with capacity 1 and a waitlist', async () => {
    await organizer.goto(`/events/${eventId}/edit`);
    // The section is drawn for a kind that takes RSVPs whether or not any have
    // been opened — the read is a 404 either way, so the contract decides.
    await expect(shown(organizer, 'rsvp-settings-form')).toBeVisible();
    await expect(shown(organizer, 'rsvp-headcount')).toContainText('not taking RSVPs yet');

    await shown(organizer, 'rsvp-capacity').fill('1');
    await shown(organizer, 'rsvp-waitlist-enabled').check();
    await shown(organizer, 'rsvp-settings-save').click();

    // Read back off the API's own answer rather than off the box that was
    // typed into: what matters is what was stored (P83d's rule).
    await expect(shown(organizer, 'rsvp-headcount')).toContainText('counted against capacity');
    await organizer.reload();
    await expect(shown(organizer, 'rsvp-capacity')).toHaveValue('1');
    await expect(shown(organizer, 'rsvp-waitlist-enabled')).toBeChecked();
  });

  test('the queue refuses a join while the event still has room', async () => {
    /*
     * "Auto, capacity trigger" **is** this refusal and not a third setting
     * (PRD §12 q642): nothing happens at the moment an event fills, and
     * joining a queue on an event with room is what answers
     * `waitlist_not_full`. The panel words it as an invitation to say Yes,
     * because it is not a failure.
     */
    await guest.goto(`/events/${eventId}`);
    await shown(guest, 'waitlist-join').click();
    await expect(shown(guest, 'waitlist-refusal')).toContainText('still room');
    expect(await waitlistEntryOf(eventId, guestId)).toBeUndefined();
  });

  test('the organizer takes the only place, and the event is full', async () => {
    await organizer.goto(`/events/${eventId}`);
    await organizer.getByRole('button', { name: 'Going', exact: true }).click();
    await expect(shown(organizer, 'rsvp-status')).toContainText('going');
    await expect(organizer.getByText('0 places left')).toBeVisible();
  });

  test('a guest joins the queue on a full event', async () => {
    await guest.goto(`/events/${eventId}`);
    await expect(shown(guest, 'waitlist-join')).toBeVisible();
    await shown(guest, 'waitlist-join').click();

    await expect(shown(guest, 'waitlist-position')).toContainText('number 1');
    // The row, not the sentence: a position rendered from a stale read would
    // look identical.
    expect((await waitlistEntryOf(eventId, guestId))?.status).toBe('waiting');
  });

  test('the organizer cancels, which frees the place', async () => {
    await organizer.goto(`/events/${eventId}`);
    await organizer.getByRole('button', { name: /Not going/i }).click();
    await expect(shown(organizer, 'rsvp-status')).toContainText('not going');
  });

  test('the freed place is offered to the front of the queue and held', async () => {
    const entry = await waitlistEntryOf(eventId, guestId);
    expect(entry?.status).toBe('offered');
    expect(entry?.claimExpiresAt).not.toBeNull();

    await guest.goto(`/events/${eventId}`);
    await expect(shown(guest, 'waitlist-offered')).toContainText('come free');
    await expect(shown(guest, 'claim-countdown')).toBeVisible();
  });

  test('the guest claims it, which is answering Yes', async () => {
    await shown(guest, 'waitlist-claim').click();
    await expect(shown(guest, 'rsvp-status')).toContainText('going');
    expect((await waitlistEntryOf(eventId, guestId))?.status).toBe('claimed');
  });

  test('a code scanned before the door opens is refused', async () => {
    // The guest's own code, minted by pressing for it — reading the page never
    // mints one, because minting replaces the last (ADR-054).
    await guest.goto(`/events/${eventId}/ticket`);
    await shown(guest, 'mint-code').click();
    await expect(shown(guest, 'attendee-qr')).toBeVisible();
    code = (await shown(guest, 'attendee-token').innerText()).trim();
    expect(code).toMatch(/^[\w-]{43}$/u);

    await organizer.goto(`/events/${eventId}/door`);
    await expect(shown(organizer, 'scanner-state')).toContainText('not open');
    await typeCode(organizer, code);
    await shown(organizer, 'scan-submit').click();
    await expect(shown(organizer, 'scan-refusal')).toContainText('not open yet');
    expect(await attendanceOf(eventId, guestId)).toBeNull();
  });

  test('the same code inside the window checks the guest in', async () => {
    // The event starts in a minute: the window opened an hour ago and closes a
    // day after it ends.
    await moveEventStart(eventId, minutesFromNow(1));
    await organizer.goto(`/events/${eventId}/door`);
    await expect(shown(organizer, 'scanner-state')).toContainText('The door is open');

    await typeCode(organizer, code);
    await shown(organizer, 'scan-submit').click();
    await expect(shown(organizer, 'scan-result')).toContainText('checked in');
    expect(await attendanceOf(eventId, guestId)).toBe('checked_in');
    await expect(shown(organizer, 'count-in')).toHaveText('1');
  });

  test('showing the code again retires the one somebody else may hold', async () => {
    /*
     * The whole mechanism (PRD §12 q639). A signature would be verifiable
     * offline and **irrevocable until it expired**, so a forwarded screenshot
     * would admit the wrong person; a rotating bearer credential means showing
     * your own code again is what kills the copy.
     */
    const stale = code;
    await guest.goto(`/events/${eventId}/ticket`);
    await shown(guest, 'mint-code').click();
    code = (await shown(guest, 'attendee-token').innerText()).trim();
    expect(code).not.toBe(stale);

    await organizer.goto(`/events/${eventId}/door`);
    await typeCode(organizer, stale);
    await shown(organizer, 'scan-submit').click();
    await expect(shown(organizer, 'scan-refusal')).toContainText('not current');
  });

  test('the organizer’s queue console draws the line it decided', async () => {
    await organizer.goto(`/events/${eventId}/queue`);
    await expect(shown(organizer, 'queue-open')).toHaveText('Yes');
    // The claimed entry has left the line; nobody is waiting behind it.
    await expect(shown(organizer, 'count-waiting')).toHaveText('0');
    await expect(shown(organizer, 'queue-weighting')).toContainText('first come, first served');
  });

  test('the door list records a no-show only when somebody says so', async () => {
    /*
     * PRD §12 q643. Nothing makes an unscanned attendee a no-show, here or in
     * any job: the organizer marks it, and the count moves only then.
     */
    await organizer.goto(`/events/${eventId}/door`);
    await expect(shown(organizer, 'count-no-show')).toHaveText('0');

    // The organizer's own row — they answered `not_going` above, so the only
    // listed attendee is the guest, who is already checked in. Clearing that
    // check-in is the reversible half, and it is `undone` in the history
    // rather than an erasure.
    const row = organizer.getByTestId('door-row').filter({ visible: true }).first();
    await row.getByRole('checkbox').check();
    await shown(organizer, 'mark-clear').click();
    await expect(shown(organizer, 'count-in')).toHaveText('0');
    expect(await attendanceOf(eventId, guestId)).toBeNull();
  });
});
