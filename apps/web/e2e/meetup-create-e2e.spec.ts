/**
 * **Create Meetup, end to end** (TASK-170 · `EVT-11`, `EVT-12`, `EVT-13`, `EVT-6`;
 * owner, 2026-10-24: "Create Meetup Event must work end to end, from the card's
 * kebab to a creator filling in every detail, with working forms").
 *
 * A Free account (the default consumer plan, with the cells a Meetup needs)
 * starts from a product card's menu and fills **every** section of
 * `/events/:id/edit`: the details (title, description, date, time, zone,
 * duration, address, how to find us, a topic and a host when the database has
 * them), the venue and the Theme the card carried, a cover photo uploaded
 * through `/api/media`, an **in-app** participant picked from the organizer's
 * friends (`event_invitee_picker`, sent as `userId`) and an **outside**
 * participant typed with an email, then an Equal split, and Send.
 *
 * Then both answer: the friend in the app (`/events/:id/invitation`, found by
 * account — which only works because the picker sent `userId`), the outsider
 * from the link in **the email the notification worker delivered** to the
 * local Mailpit (`support/mailbox.ts`) — no planted token. Both approve, and
 * the event is Confirmed.
 *
 * Along the way, every form that can refuse is made to: the details save with
 * an impossible duration and the typed row with a malformed address, and each
 * keeps what was typed with its sentence beside the box. The edit page is
 * axe-clean (colour contrast is `a11y.spec.ts`'s, as in every feature spec).
 *
 * ## What the fixtures do, and why
 *
 * The listing and its venue (`seedListing`, `makeVenue`), the plan cells a
 * Meetup needs on the default plan (`allowEventCreation`), the masonry and the
 * two TASK-170 flags and `friends_enabled` (each restored to what it was; the
 * friends source suggests nobody while friends are off, which a fresh CI
 * database starts with), and the friendship — each an
 * operator's or another feature's decision, not this spec's subject. Every
 * context carries the edge's `cf-ipcountry: CA`: a long-lived local database
 * can hold a region allow-list for `event.create.meetup` (P57's pilot) that a
 * request from nowhere fails; a fresh CI database has none, and the header is
 * then just a country.
 *
 * Needs api-core, notification-worker and Mailpit (all three in CI's
 * Playwright jobs). The publish-only-if-sent rule itself (EVT-12) is proved
 * against PostgreSQL and Redis in `apps/api/test/integration/
 * publish-and-send.integration.test.ts`; here it is the Send button.
 */

/* oxlint-disable no-await-in-loop -- each loop drives ONE page in sequence. */

import { deflateSync } from 'node:zlib';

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
  makeVenue,
  restoreDateEventMatchRule,
  restoreFlagState,
  seedListing,
  userIdByDisplayName,
  type SeededListing,
} from './support/fixtures';
import { MAILBOX_REQUIRED, invitationPathIn, mailboxIsUp, waitForMail } from './support/mailbox';

const PREFIX = 'p170meetup';
const EDGE = { 'cf-ipcountry': 'CA' } as const;
const FLAGS = ['event_invitee_picker', 'event_link_previews', 'friends_enabled'] as const;

let listing: SeededListing;
const flagsFound = new Map<string, string>();

/** A test id on the page in view: Next keeps the previous route mounted and hidden. */
function shown(page: Page, testId: string) {
  return page.getByTestId(testId).filter({ visible: true });
}

function daysAhead(days: number): string {
  return new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
}

/** A solid-colour PNG, encoded by hand so the spec needs no image library. */
function solidPng(width: number, height: number, rgb: readonly [number, number, number]): Buffer {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xed_b8_83_20 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (bytes: Buffer): number => {
    let c = 0xff_ff_ff_ff;
    for (const byte of bytes) c = (crcTable[(c ^ byte) & 0xff] ?? 0) ^ (c >>> 8);
    return (c ^ 0xff_ff_ff_ff) >>> 0;
  };
  const chunk = (type: string, data: Buffer): Buffer => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const sum = Buffer.alloc(4);
    sum.writeUInt32BE(crc(body));
    return Buffer.concat([length, body, sum]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8);
  const row = Buffer.concat([
    Buffer.from([0]),
    Buffer.from(Array.from({ length: width }, () => rgb).flat()),
  ]);
  const pixels = deflateSync(Buffer.concat(Array.from({ length: height }, () => row)));
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', pixels),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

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

/**
 * The card's kebab → Create Meetup. Main draws "Create Event ▸ Meetup Event";
 * PR #145 relabels the entry "Create Meetup". Either way it fires the same
 * `createEventDraft` and lands on `/events/new?draft=`.
 */
async function createMeetupFromCard(page: Page, productName: string): Promise<void> {
  const card = page.getByRole('article').filter({ hasText: productName }).first();
  await card.getByRole('button', { name: `More actions for ${productName}` }).click();
  await expect(page.getByRole('menu').first()).toBeVisible();
  const direct = page.getByRole('menuitem', { name: 'Create Meetup', exact: true });
  if ((await direct.count()) > 0) {
    await direct.click();
  } else {
    // By keyboard: the submenu's item re-renders while Radix animates it in,
    // and a pointer click races the animation (seen locally since TASK-086c).
    const submenu = page.getByRole('menuitem', { name: /^Create Event/u });
    await submenu.focus();
    await page.keyboard.press('ArrowRight');
    const meetup = page.getByRole('menuitem', { name: /^Meetup Event/u });
    await expect(meetup).toBeFocused();
    await page.keyboard.press('Enter');
  }
  await page.waitForURL(/\/events\/new\?draft=/u);
}

test.describe('Create Meetup end to end (TASK-170)', () => {
  test.describe.configure({ mode: 'serial' });

  test.beforeAll(async () => {
    test.setTimeout(240_000);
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
    await restoreDateEventMatchRule();
  });

  test('card → Create Meetup → every field → a friend in-app and an outsider by email → Confirmed', async ({
    browser,
  }) => {
    test.setTimeout(480_000);
    const organizer = await person(browser, 'Olive');
    const friend = await person(browser, 'Femi');
    await allowEventCreation(organizer.userId, { dateMode: false });
    await befriend(organizer.userId, friend.userId);
    const page = organizer.page;

    /* --- The card's kebab → Create Meetup → /events/new → title → edit ------ */
    await page.goto('/');
    await createMeetupFromCard(page, listing.productName);
    const title = `${PREFIX} picnic ${Date.now().toString(36)}`;
    await page.getByLabel('Title').fill(title);
    await page.getByRole('button', { name: 'Continue' }).click();
    await page.waitForURL(/\/events\/[0-9a-f-]{36}\/edit$/u);
    const eventId = /\/events\/([0-9a-f-]{36})\/edit$/u.exec(page.url())?.[1] ?? '';
    expect(eventId).not.toBe('');

    /* --- Details: refused first, every box kept; then saved ------------------ */
    const details = page.getByRole('form', { name: 'Event details' });
    const description = 'Bring a blanket. We share the cheese and the bread.';
    await details.getByLabel('Description').fill(description);
    await details.getByLabel('Date').fill(daysAhead(12));
    await details.getByLabel('Start time').fill('18:30');
    await details.getByLabel('Time zone').selectOption('America/Toronto');
    await details.getByLabel('Address').fill('1 Queen St W, Toronto');
    await details.getByLabel('How to find us').fill('By the fountain, blue blanket.');
    const topic = details.getByRole('group', { name: 'Topics' }).getByRole('checkbox').first();
    if ((await topic.count()) > 0) await topic.check();
    const host = details.getByRole('checkbox', { name: friend.displayName });
    if ((await host.count()) > 0) await host.check();
    // Inside the box's own `max`, past the server's `event.max_duration_minutes`
    // (10,080): a refusal only the API can make.
    await details.getByLabel('Duration (minutes)').fill('20000');
    await details.getByRole('button', { name: 'Save details' }).click();
    // The API's schedule refusal names no field, so its sentence is the form's
    // (a follow-up binds it to the box — TASK-179); every box stays as typed.
    await expect(
      details.getByText(/^A duration must be between 1 and \d+ minutes\.$/u),
    ).toBeVisible();
    // A refusal keeps every box as typed.
    await expect(details.getByLabel('Title')).toHaveValue(title);
    await expect(details.getByLabel('Description')).toHaveValue(description);
    await expect(details.getByLabel('Address')).toHaveValue('1 Queen St W, Toronto');
    await expect(details.getByLabel('Duration (minutes)')).toHaveValue('20000');
    await details.getByLabel('Duration (minutes)').fill('150');
    await details.getByRole('button', { name: 'Save details' }).click();
    await expect(details.getByText('Details saved.')).toBeVisible();

    /* --- Cover photo, through /api/media ------------------------------------- */
    const cover = solidPng(1200, 800, [40, 120, 90]);
    const coverForm = page.getByRole('form', { name: 'Cover photo' });
    await coverForm.getByLabel('Cover photo', { exact: true }).setInputFiles({
      name: 'picnic.png',
      mimeType: 'image/png',
      buffer: cover,
    });
    await expect(
      coverForm.getByText('A cover photo is set. Upload another to replace it.'),
    ).toBeVisible({ timeout: 30_000 });

    /* --- Venue and Theme: what the card carried ------------------------------ */
    await expect(page.locator('#venue')).toContainText(listing.name);
    await expect(page.getByTestId('event-theme')).toContainText(listing.productName);

    /* --- Participants: a friend picked in-app, an outsider typed ------------- */
    const picker = page.getByTestId('invitee-picker');
    await expect(picker).toBeVisible();
    const pickable = picker.getByRole('list', { name: 'People you can invite' });
    await expect(pickable.getByText(friend.displayName)).toBeVisible();
    await expect(pickable.getByText('Friend')).toBeVisible();
    await picker.getByRole('button', { name: `Invite ${friend.displayName}` }).click();
    const list = page.getByRole('list', { name: 'Participants' });
    await expect(list.getByText(friend.displayName, { exact: true })).toBeVisible();
    // Invited people leave the suggestions.
    await expect(pickable.getByText(friend.displayName)).toHaveCount(0);

    const outsider = `p170-out-${Date.now().toString(36)}@example.test`;
    const add = page.getByRole('form', { name: 'Add a participant' });
    await add.getByLabel('Name').fill('Ola Outside');
    await add.getByLabel('Email').fill('ola@nowhere');
    await add.getByRole('button', { name: 'Add participant' }).click();
    await expect(add.getByLabel('Email')).toHaveAccessibleDescription(/.+/u);
    await expect(add.getByLabel('Name')).toHaveValue('Ola Outside');
    await expect(add.getByLabel('Email')).toHaveValue('ola@nowhere');
    await add.getByLabel('Email').fill(outsider);
    await add.getByRole('button', { name: 'Add participant' }).click();
    await expect(list.getByText('Ola Outside', { exact: true })).toBeVisible();

    /* --- Cost share: Equal --------------------------------------------------- */
    const costShare = page.getByRole('form', { name: 'Cost sharing' });
    await costShare.getByLabel('How is the cost shared?').selectOption({ label: 'Equal split' });
    await costShare.getByLabel(/^Your estimate/u).fill('90');
    await costShare.getByRole('button', { name: 'Save cost sharing' }).click();
    await expect(costShare.getByText('Cost sharing saved.')).toBeVisible();
    await expect(costShare.getByRole('row', { name: /^Organizer/u })).toContainText('34');

    /* --- The whole edit page, axe-clean ------------------------------------- */
    const { violations } = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
      .disableRules(['color-contrast'])
      .analyze();
    expect(violations.map((violation) => violation.id)).toEqual([]);

    /* --- Send: published only because the invitations went out -------------- */
    const send = page.getByRole('form', { name: 'Send invitations' });
    await expect(shown(page, 'send-missing')).toHaveCount(0);
    await send.getByRole('button', { name: 'Send invitations' }).click();
    await page.waitForURL(new RegExp(`/events/${eventId}$`, 'u'));
    await expect(shown(page, 'event-state')).toHaveText('Sent');

    /* --- The link unfurls for somebody signed out (EVT-13, q1267) ----------- */
    const anonymous = await browser.newContext({ extraHTTPHeaders: EDGE });
    const html = await (await anonymous.request.get(`/events/${eventId}`)).text();
    const image = `/api/events/${eventId}/preview-image`;
    expect(html).toMatch(new RegExp(`<meta property="og:image" content="[^"]*${image}"`, 'u'));
    expect(html).toContain('<meta name="twitter:card" content="summary_large_image"');
    expect(html).toMatch(
      new RegExp(`<meta property="og:url" content="[^"?]*/events/${eventId}"`, 'u'),
    );
    const picture = await anonymous.request.get(image);
    expect(picture.status()).toBe(200);
    expect(picture.headers()['content-type']).toBe('image/png');

    /* --- The friend answers in the app, found by account -------------------- */
    await friend.page.goto(`/events/${eventId}/invitation`);
    await expect(friend.page.getByTestId('invitation-status')).toHaveText(
      'Your answer so far: Invited',
    );
    await friend.page
      .getByRole('form', { name: 'Answer the invitation' })
      .getByRole('button', { name: 'Approve' })
      .click();
    await friend.page.waitForURL(
      new RegExp(`/events/${eventId}/invitation\\?answered=approve$`, 'u'),
    );
    await expect(friend.page.getByTestId('invitation-status')).toHaveText(
      'Your answer so far: Accepted',
    );

    /* --- The outsider answers from the email the worker delivered ----------- */
    const mail = await waitForMail(outsider, { timeoutMs: 90_000 });
    expect(mail.text + mail.html).toContain(title);
    const visitor = await browser.newContext({ extraHTTPHeaders: EDGE });
    const outside = await visitor.newPage();
    const invitationPath = invitationPathIn(mail, eventId);
    // The mailed-link page declares no preview: its bearer token never reaches one.
    const invitationHtml = await (await anonymous.request.get(invitationPath)).text();
    expect(invitationHtml).not.toMatch(/property="og:|name="twitter:/u);
    await anonymous.close();
    await outside.goto(invitationPath);
    await expect(outside.getByRole('heading', { level: 1 })).toHaveText(title);
    await outside
      .getByRole('form', { name: 'Answer the invitation' })
      .getByRole('button', { name: 'Approve' })
      .click();
    await outside.waitForURL(
      new RegExp(`/i/${eventId}/answered\\?answer=approve&state=Confirmed$`, 'u'),
    );

    /* --- Confirmed ----------------------------------------------------------- */
    await page.goto(`/events/${eventId}`);
    await expect(shown(page, 'event-state')).toHaveText('Confirmed');

    await visitor.close();
    await friend.context.close();
    await organizer.context.close();
  });
});
