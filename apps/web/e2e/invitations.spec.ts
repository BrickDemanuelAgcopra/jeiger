/**
 * P53 acceptance: **participant counter-proposes → organizer rejects → new
 * round → approve → Confirmed.**
 *
 * Against the real API, PostgreSQL and Redis, two people in two browser
 * contexts, through the pages each of them uses:
 *
 * 1. The organizer makes a Date Event (P52's form) with one invitee under 50-50
 *    and sends it. On the response console the invitee is `Invited`, round 0 of
 *    3, with the invitations' countdown — and **Re-send** issues a new link.
 * 2. **By link** (`/i/:id?t=`, no account): the invitee sees the summary and the
 *    table, counter-proposes a later time, and lands on the answered page. The
 *    same link then says it was already answered.
 * 3. The organizer sees the **counter-proposal card** (round 1 of 3, the proposed
 *    time, its countdown) and **rejects** it: a new round, the invitee `Invited`
 *    again, the rejected round in the history.
 * 4. **In-app** (`/events/:id/invitation`): the invitee, now signed in, opens
 *    their spent link and is sent in-app, then counter-proposes again.
 * 5. The organizer **approves** round 2: the invitee `Accepted`, the event
 *    **Confirmed** — on the console, on the event page and on the invitee's
 *    in-app form, which now offers nothing.
 *
 * A second test sweeps the four new pages for axe violations and CSP reports.
 *
 * ## What the fixtures do by SQL, and why
 *
 * - **The link.** The API emails and texts the plaintext token and keeps only
 *   its hash, so the spec plants a token of the same shape on the row
 *   (`plantInvitationLink`) — what receiving the message achieves. Each time
 *   the API issues a new link (re-send, new round) the spec plants again, which
 *   also proves the page answers the *current* link.
 * - **The account link** for the in-app round (`linkParticipantToAccount`):
 *   PRD §12 q247 — address-matched participants are not yet linked to accounts.
 * - The plan cells, rollout flags and Date Mode, as `events.spec.ts` does.
 */

/* oxlint-disable no-await-in-loop -- the sweep navigates one page object route by route. */

import { AxeBuilder } from '@axe-core/playwright';
import { expect, test, type Browser, type Page } from '@playwright/test';

import { API_REQUIRED, apiIsUp, freshAccount, registerThroughForm } from './support/api';
import { collectCspViolations, describeViolations } from './support/csp';
import {
  allowEventCreation,
  cleanUpAccounts,
  cleanUpEvents,
  DATABASE_REQUIRED,
  databaseIsLocal,
  disableFlag,
  linkParticipantToAccount,
  restoreDateEventMatchRule,
  plantInvitationLink,
  userIdByDisplayName,
  restoreGlobalConfig,
  setGlobalConfig,
} from './support/fixtures';

/*
 * TASK-240 (`EVT-21`) refuses Send below `event.min_theme_products` (default 1).
 * This spec's subject is not the Theme, so it turns the minimum off for its run
 * and puts back what it found — a rule the spec predated, like `no_cost`.
 */
const THEME_MINIMUM = 'event.min_theme_products';
let themeMinimumBefore: unknown;
let themeMinimumSet = false;

const PREFIX = 'p53invites';
const INVITEE = 'Riley';

/** A test id on the page the person is looking at (Next keeps the previous route mounted, hidden). */
function shown(page: Page, testId: string) {
  return page.getByTestId(testId).filter({ visible: true });
}

/** `days` from now, as the date input takes it. */
function daysAhead(days: number): string {
  return new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
}

async function signUp(page: Page, options: { organizer: boolean }): Promise<string> {
  const account = freshAccount();
  account.displayName = `${PREFIX} ${account.displayName}`;
  await registerThroughForm(page, account);
  const userId = await userIdByDisplayName(account.displayName);
  if (options.organizer) await allowEventCreation(userId, { dateMode: true });
  return userId;
}

/** P52's form: a Date Event with one invitee under 50-50, sent. Answers its id. */
async function sendDateEvent(page: Page, title: string): Promise<string> {
  await page.goto('/events/new');
  await page.getByLabel('Date Event', { exact: true }).check();
  await page.getByLabel('Title').fill(title);
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.waitForURL(/\/events\/[0-9a-f-]{36}\/edit$/u);
  const eventId = /\/events\/([0-9a-f-]{36})\/edit$/u.exec(page.url())?.[1] ?? '';

  const details = page.getByRole('form', { name: 'Event details' });
  await details.getByLabel('Date').fill(daysAhead(7));
  await details.getByLabel('Start time').fill('19:00');
  await details.getByLabel('Duration (minutes)').fill('120');
  await details.getByLabel('Time zone').selectOption('Europe/London');
  await details.getByRole('button', { name: 'Save details' }).click();
  await expect(details.getByText('Details saved.')).toBeVisible();

  const add = page.getByRole('form', { name: 'Add a participant' });
  await add.getByLabel('Name').fill(INVITEE);
  await add.getByLabel('Email').fill(`p53-riley-${Date.now()}@example.test`);
  await add.getByRole('button', { name: 'Add participant' }).click();
  await expect(
    page.getByRole('list', { name: 'Participants' }).getByText(INVITEE, { exact: true }),
  ).toBeVisible();

  const costShare = page.getByRole('form', { name: 'Cost sharing' });
  await costShare.getByLabel('How is the cost shared?').selectOption({ label: '50-50' });
  await costShare.getByRole('button', { name: 'Save cost sharing' }).click();
  await expect(costShare.getByText('Cost sharing saved.')).toBeVisible();

  const send = page.getByRole('form', { name: 'Send invitations' });
  await send.getByRole('button', { name: 'Send invitations' }).click();
  await page.waitForURL(new RegExp(`/events/${eventId}$`, 'u'));
  await expect(shown(page, 'event-state')).toHaveText('Sent');
  return eventId;
}

/** The invitee's row on the console. */
function inviteeRow(page: Page) {
  return page.getByTestId('response-row').filter({ visible: true, hasText: INVITEE });
}

/** Open the counter panel, propose a start time, send. */
async function counterProposeTime(page: Page, date: string, time: string): Promise<void> {
  const answer = page.getByRole('form', { name: 'Answer the invitation' });
  await answer.getByRole('button', { name: 'Counter-propose' }).click();
  // 50-50 takes a share too; the steps are the server's and the default is "keep".
  await expect(answer.getByLabel('Your share')).toHaveValue('');
  await answer.getByLabel('Date').fill(date);
  await answer.getByLabel('Start time').fill(time);
  await answer.getByRole('button', { name: 'Send counter-proposal' }).click();
}

async function newPerson(browser: Browser): Promise<Page> {
  const context = await browser.newContext();
  return context.newPage();
}

test.describe('invitations and the response console (P53)', () => {
  test.describe.configure({ mode: 'serial' });

  test.beforeAll(async () => {
    test.skip(!(await apiIsUp()), API_REQUIRED);
    test.skip(!(await databaseIsLocal()), DATABASE_REQUIRED);
    themeMinimumBefore = await setGlobalConfig(THEME_MINIMUM, 0);
    themeMinimumSet = true;
    await cleanUpEvents(PREFIX);
    await cleanUpAccounts(PREFIX);
  });

  test.afterAll(async () => {
    if (!(await databaseIsLocal())) return;
    if (themeMinimumSet) await restoreGlobalConfig(THEME_MINIMUM, themeMinimumBefore);
    await cleanUpEvents(PREFIX);
    await cleanUpAccounts(PREFIX);
    await disableFlag('date_events');
    await disableFlag('rps_challenge');
    await restoreDateEventMatchRule();
  });

  test('counter-propose → reject → new round → counter in-app → approve → Confirmed', async ({
    page: organizer,
    browser,
  }) => {
    test.setTimeout(300_000);
    await signUp(organizer, { organizer: true });
    const eventId = await sendDateEvent(organizer, `${PREFIX} dinner`);

    /* --- The console before anyone answers; re-send (q312) ------------------ */
    await organizer.getByRole('link', { name: 'Responses' }).click();
    await organizer.waitForURL(new RegExp(`/events/${eventId}/responses$`, 'u'));
    await expect(shown(organizer, 'event-state')).toHaveText('Sent');
    await expect(inviteeRow(organizer).getByTestId('participant-status')).toHaveText('Invited');
    await expect(inviteeRow(organizer).getByTestId('rounds-used')).toHaveText('Round 0 of 3');
    await expect(shown(organizer, 'invites-countdown')).toHaveText(/^\d+d \d+h$/u);
    await inviteeRow(organizer)
      .getByRole('button', { name: `Re-send the invitation to ${INVITEE}` })
      .click();
    await expect(
      inviteeRow(organizer).getByText('A new link was sent.', { exact: false }),
    ).toBeVisible();

    /* --- CS-5 by link: the invitee counter-proposes a later time ------------ */
    const first = await plantInvitationLink(eventId, INVITEE);
    const invitee = await newPerson(browser);
    await invitee.goto(`/i/${eventId}?t=${first.token}`);
    await expect(invitee.getByRole('heading', { level: 1 })).toHaveText(`${PREFIX} dinner`);
    await expect(invitee.getByTestId('invitation-status')).toHaveText(
      'Your answer so far: Invited',
    );
    await expect(invitee.getByText('50-50')).toBeVisible();
    await expect(invitee.getByRole('table')).toContainText(INVITEE);
    await counterProposeTime(invitee, daysAhead(8), '20:00');
    await invitee.waitForURL(
      new RegExp(`/i/${eventId}/answered\\?answer=counter&state=Sent$`, 'u'),
    );
    await expect(invitee.getByRole('heading', { level: 1 })).toHaveText('Counter-proposal sent.');
    expect(invitee.url()).not.toContain(first.token);

    // The link was spent by that answer.
    await invitee.goto(`/i/${eventId}?t=${first.token}`);
    await expect(invitee.getByTestId('invitation-used')).toBeVisible();

    /* --- CS-6: the organizer rejects round 1 -------------------------------- */
    await organizer.reload();
    const card = inviteeRow(organizer).getByTestId('counter-card');
    await expect(inviteeRow(organizer).getByTestId('participant-status')).toHaveText(
      'Counter-proposed',
    );
    await expect(card).toContainText('Counter-proposal · round 1 of 3');
    await expect(card).toContainText('Time:');
    // Formatted for the locale in the event zone: 20:00 or 08:00 PM.
    await expect(card).toContainText(/20:00|08:00 PM/u);
    await card.getByRole('button', { name: 'Reject' }).click();
    await organizer.waitForURL(/\?decided=rejected_new_round$/u);
    await expect(shown(organizer, 'decision-outcome')).toContainText('new link for the next round');
    await expect(inviteeRow(organizer).getByTestId('participant-status')).toHaveText('Invited');
    await expect(inviteeRow(organizer).getByTestId('rounds-used')).toHaveText('Round 1 of 3');
    await expect(inviteeRow(organizer).getByTestId('counter-card')).toHaveCount(0);
    await inviteeRow(organizer).getByText('1 earlier round').click();
    await expect(inviteeRow(organizer).getByTestId('round-history')).toContainText(
      'Round 1: rejected',
    );

    /* --- New round, in-app: the spent link sends a signed-in invitee in-app -- */
    const inviteeUserId = await signUp(invitee, { organizer: false });
    await linkParticipantToAccount(first.participantId, inviteeUserId);
    await invitee.goto(`/i/${eventId}?t=${first.token}`);
    await invitee.waitForURL(new RegExp(`/events/${eventId}/invitation$`, 'u'));
    await expect(invitee.getByTestId('invitation-status')).toHaveText(
      'Your answer so far: Invited',
    );
    await counterProposeTime(invitee, daysAhead(9), '18:30');
    await invitee.waitForURL(new RegExp(`/events/${eventId}/invitation\\?answered=counter$`, 'u'));
    await expect(shown(invitee, 'invitation-answered')).toContainText('Counter-proposal sent.');
    await expect(invitee.getByTestId('invitation-status')).toHaveText(
      'Your answer so far: Counter-proposed',
    );

    /* --- CS-6: the organizer approves round 2 → Confirmed ------------------- */
    await organizer.goto(`/events/${eventId}/responses`);
    const second = inviteeRow(organizer).getByTestId('counter-card');
    await expect(second).toContainText('Counter-proposal · round 2 of 3');
    await expect(second).toContainText(/18:30|06:30 PM/u);
    await second.getByRole('button', { name: 'Approve' }).click();
    await organizer.waitForURL(/\?decided=approved$/u);
    await expect(shown(organizer, 'decision-outcome')).toContainText('Counter-proposal approved.');
    await expect(shown(organizer, 'event-state')).toHaveText('Confirmed');
    await expect(inviteeRow(organizer).getByTestId('participant-status')).toHaveText('Accepted');
    // Nothing left to decide or re-send.
    await expect(inviteeRow(organizer).getByRole('button')).toHaveCount(0);

    await organizer.goto(`/events/${eventId}`);
    await expect(shown(organizer, 'event-state')).toHaveText('Confirmed');
    // The approved time is the event's time now.
    await expect(shown(organizer, 'event-when')).toContainText(/18:30|06:30 PM/u);

    await invitee.goto(`/events/${eventId}/invitation`);
    await expect(invitee.getByTestId('invitation-state')).toHaveText('Confirmed');
    await expect(invitee.getByTestId('invitation-closed')).toBeVisible();
    await invitee.context().close();
  });

  test('the invitation pages and the console are axe- and CSP-clean; a forged link is not found', async ({
    page: organizer,
    browser,
  }) => {
    test.setTimeout(240_000);
    await signUp(organizer, { organizer: true });
    const eventId = await sendDateEvent(organizer, `${PREFIX} sweep`);
    const link = await plantInvitationLink(eventId, INVITEE);

    const visitor = await newPerson(browser);
    const violations = await collectCspViolations(visitor);
    const routes = [
      `/i/${eventId}?t=${link.token}`,
      `/i/${eventId}?t=${'A'.repeat(43)}`,
      `/i/${eventId}/answered?answer=approve&state=PartiallyAccepted`,
    ];
    for (const route of routes) {
      await visitor.goto(route, { waitUntil: 'networkidle' });
      await expect(visitor.locator('h1').filter({ visible: true })).toHaveCount(1);
      const { violations: axe } = await new AxeBuilder({ page: visitor })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
        .disableRules(['color-contrast'])
        .analyze();
      expect(
        axe.map((v) => `${v.id}: ${v.nodes.map((node) => node.html).join(' | ')}`),
        route.replace(link.token, '<token>'),
      ).toEqual([]);
    }
    // A token that was never issued reads as not found, and the page says so.
    await visitor.goto(routes[1] ?? '');
    await expect(visitor.getByTestId('invitation-not_found')).toBeVisible();
    // The link page never leaks its URL in a Referer.
    await visitor.goto(routes[0] ?? '');
    await expect(visitor.locator('meta[name="referrer"]')).toHaveAttribute(
      'content',
      'no-referrer',
    );
    expect(violations, describeViolations('/i/*', violations)).toEqual([]);
    await visitor.context().close();

    const sweep = await organizer.context().newPage();
    const organizerViolations = await collectCspViolations(sweep);
    await sweep.goto(`/events/${eventId}/responses`, { waitUntil: 'networkidle' });
    await expect(sweep.locator('h1').filter({ visible: true })).toHaveCount(1);
    const { violations: axe } = await new AxeBuilder({ page: sweep })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
      .disableRules(['color-contrast'])
      .analyze();
    expect(axe.map((v) => `${v.id}: ${v.nodes.map((node) => node.html).join(' | ')}`)).toEqual([]);
    expect(
      organizerViolations,
      describeViolations('/events/*/responses', organizerViolations),
    ).toEqual([]);

    // The console is the organizer's only: anybody else gets the not-found page.
    const stranger = await newPerson(browser);
    await signUp(stranger, { organizer: false });
    await stranger.goto(`/events/${eventId}/responses`);
    await expect(stranger.getByRole('heading', { name: 'Page not found' })).toBeVisible();
    await stranger.context().close();
  });
});
