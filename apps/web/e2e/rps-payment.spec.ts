/**
 * TASK-211 · `RPS-5` (PRD §12 q1335 D1, q1338): **the loser confirms before
 * anybody pays.** product → Date Event → RPS → the loser's pop-up.
 *
 * Each test sends a Date Event under the RPS Challenge to an invitee with an
 * account (`play.spec.ts`'s form walk), the invitee accepts, and two browsers
 * play a best-of-three that the **organizer** wins — so the invitee lost and is
 * the one the pop-up asks:
 *
 * 1. Yes, from the play page: closing the result sheet re-reads the page, the
 *    pop-up opens there, and Yes confirms the event with the loser at 100%.
 * 2. Cancel the date, from the event page: the event is cancelled, nothing is
 *    settled, and the winner was never offered the cancel.
 * 3. No → the loser picks 70% → the winner's pop-up shows the split → Yes →
 *    Confirmed at 70/30.
 *
 * The events carry no venue and no product price, so a confirmed one settles
 * nothing to charge; the charge itself (once, idempotently, for the confirmed
 * split) is the API integration suite's. Here what is asserted is what each
 * person sees and the state the API reaches.
 *
 * `date_events` and `rps_challenge` are read before and put back after;
 * `allowEventCreation` grants the cells this needs, as `play.spec.ts` does.
 * Needs api-core, its stores and the game server; skips otherwise.
 */

/* oxlint-disable no-await-in-loop -- two pages are driven one after the other on purpose,
   and the API's listeners finish after the request that caused them. */

import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';

import {
  API_REQUIRED,
  apiIsUp,
  freshAccount,
  GAME_SERVER_REQUIRED,
  gameServerIsUp,
  registerThroughForm,
} from './support/api';
import {
  allowEventCreation,
  cleanUpAccounts,
  cleanUpEvents,
  costShareOf,
  DATABASE_REQUIRED,
  databaseIsLocal,
  flagStateOf,
  gameIdByEvent,
  linkParticipantToAccount,
  participantIdByName,
  restoreDateEventMatchRule,
  restoreFlagState,
  settlementOf,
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

const PREFIX = 't211pay';
const INVITEE = 'Robin';
const FLAGS = ['date_events', 'rps_challenge'] as const;
const flagsBefore = new Map<string, string>();

function shown(page: Page, testId: string) {
  return page.getByTestId(testId).filter({ visible: true });
}

function daysAhead(days: number): string {
  return new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
}

interface Person {
  readonly context: BrowserContext;
  readonly page: Page;
  readonly userId: string;
}

async function person(browser: Browser, options: { organizer: boolean }): Promise<Person> {
  const context = await browser.newContext();
  const page = await context.newPage();
  const account = freshAccount();
  account.displayName = `${PREFIX} ${account.displayName}`;
  await registerThroughForm(page, account);
  const userId = await userIdByDisplayName(account.displayName);
  if (options.organizer) await allowEventCreation(userId, { dateMode: true });
  return { context, page, userId };
}

/** `play.spec.ts`'s form walk: a Date Event under the RPS Challenge, sent. Answers its id. */
async function sendChallenge(page: Page, title: string, inviteeUserId: string): Promise<string> {
  await page.goto('/events/new');
  const kind = page.getByLabel('Date Event', { exact: true });
  if ((await kind.count()) > 0) await kind.check();
  else await expect(page.getByText('Date Event', { exact: true })).toBeVisible();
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
  await add.getByLabel('Email').fill(`t211-robin-${Date.now()}@example.test`);
  await add.getByRole('button', { name: 'Add participant' }).click();
  await expect(
    page.getByRole('list', { name: 'Participants' }).getByText(INVITEE, { exact: true }),
  ).toBeVisible();
  // No identity port links an address to an account yet (PRD §12 q247, q348).
  await linkParticipantToAccount(await participantIdByName(eventId, INVITEE), inviteeUserId);
  await page.reload();

  const costShare = page.getByRole('form', { name: 'Cost sharing' });
  await costShare
    .getByLabel('How is the cost shared?')
    .selectOption({ label: 'Rock-Paper-Scissors Challenge' });
  await costShare.getByRole('button', { name: 'Save cost sharing' }).click();
  await expect(costShare.getByText('Cost sharing saved.')).toBeVisible();

  const send = page.getByRole('form', { name: 'Send invitations' });
  await send.getByRole('button', { name: 'Send invitations' }).click();
  await page.waitForURL(new RegExp(`/events/${eventId}$`, 'u'));
  await expect(shown(page, 'event-state')).toHaveText('Sent');
  return eventId;
}

async function openArena(page: Page, gameId: string): Promise<void> {
  await page.goto(`/play/${gameId}`);
  await expect(shown(page, 'play-arena')).toHaveAttribute('data-room-status', 'connected', {
    timeout: 20_000,
  });
}

/** `play.spec.ts`'s keyboard pick: focus the tile, press Space, commit. */
async function commit(page: Page, hand: 'rock' | 'paper' | 'scissors'): Promise<void> {
  const tile = page.getByRole('radio', { name: `Pick ${hand}` });
  await tile.focus();
  await page.keyboard.press('Space');
  await expect(tile).toBeChecked();
  await page.getByRole('button', { name: `Commit ${hand}` }).click();
  await expect(page.getByRole('button', { name: `Commit ${hand}` })).toHaveCount(0);
  await expect(page.getByTestId('rps-send-error')).toHaveCount(0);
}

/**
 * Send, accept and play best-of-three with the organizer winning both cycles,
 * so the invitee lost. Leaves both on the play page, the invitee's sheet saying
 * the result.
 */
async function playToResult(
  organizer: Person,
  invitee: Person,
  title: string,
): Promise<{ eventId: string; gameId: string }> {
  const eventId = await sendChallenge(organizer.page, title, invitee.userId);
  await invitee.page.goto(`/events/${eventId}/invitation`);
  await invitee.page.getByRole('button', { name: 'Approve' }).click();
  await invitee.page.waitForURL(new RegExp(`/events/${eventId}/invitation\\?answered=`, 'u'));
  const gameId = await gameIdByEvent(eventId);

  await openArena(organizer.page, gameId);
  await openArena(invitee.page, gameId);
  await commit(organizer.page, 'rock');
  await commit(invitee.page, 'scissors');
  for (const page of [organizer.page, invitee.page]) {
    await expect(page.getByRole('dialog')).toContainText('Rock crushes scissors.', {
      timeout: 20_000,
    });
    await page.getByTestId('rps-next-cycle').click();
  }
  await commit(organizer.page, 'paper');
  await commit(invitee.page, 'rock');
  await expect(invitee.page.getByRole('dialog')).toContainText('You lost the match.', {
    timeout: 20_000,
  });
  return { eventId, gameId };
}

/** The negotiation state, once the API's listeners have caught up. */
async function stateBecomes(eventId: string, state: string): Promise<void> {
  await expect
    .poll(async () => (await costShareOf(eventId)).state, { timeout: 30_000 })
    .toBe(state);
}

test.describe('who pays after the match (TASK-211)', () => {
  test.describe.configure({ mode: 'serial' });

  test.beforeAll(async () => {
    test.skip(!(await apiIsUp()), API_REQUIRED);
    test.skip(!(await databaseIsLocal()), DATABASE_REQUIRED);
    themeMinimumBefore = await setGlobalConfig(THEME_MINIMUM, 0);
    themeMinimumSet = true;
    test.skip(!(await gameServerIsUp()), GAME_SERVER_REQUIRED);
    for (const key of FLAGS) flagsBefore.set(key, await flagStateOf(key));
    await cleanUpEvents(PREFIX);
  });

  test.afterAll(async () => {
    if (!(await databaseIsLocal())) return;
    if (themeMinimumSet) await restoreGlobalConfig(THEME_MINIMUM, themeMinimumBefore);
    await cleanUpEvents(PREFIX);
    await cleanUpAccounts(PREFIX);
    for (const [key, state] of flagsBefore) await restoreFlagState(key, state);
    await restoreDateEventMatchRule();
  });

  test('the loser says Yes in the pop-up on the play page → Confirmed, loser 100%', async ({
    browser,
  }) => {
    test.setTimeout(420_000);
    const organizer = await person(browser, { organizer: true });
    const invitee = await person(browser, { organizer: false });
    try {
      const { eventId } = await playToResult(organizer, invitee, `${PREFIX} ramen`);

      // The result is a suggestion: nothing is confirmed until the loser says so.
      expect((await costShareOf(eventId)).state).toBe('PartiallyAccepted');

      // Closing the result sheet re-reads the page; the question opens in its place.
      await invitee.page.keyboard.press('Escape');
      const ask = invitee.page.getByRole('dialog', {
        name: 'You lost — will you pay for the date?',
      });
      await expect(ask).toBeVisible({ timeout: 20_000 });
      await expect(ask).toContainText('Nothing is charged until you confirm.');
      await ask.getByRole('button', { name: "Yes, I'll pay" }).click();

      await stateBecomes(eventId, 'Confirmed');
      const settled = await costShareOf(eventId);
      expect(settled.organizerPct).toBe(0);
      expect(settled.shares.find((share) => share.userId === invitee.userId)?.pct).toBe(100);
      await organizer.page.goto(`/events/${eventId}`);
      await expect(shown(organizer.page, 'event-state')).toHaveText('Confirmed');
      await expect(organizer.page.getByTestId('rps-payment-dialog')).toHaveCount(0);
    } finally {
      await organizer.context.close();
      await invitee.context.close();
    }
  });

  test('the loser cancels the date from the event page → cancelled, nothing settled', async ({
    browser,
  }) => {
    test.setTimeout(420_000);
    const organizer = await person(browser, { organizer: true });
    const invitee = await person(browser, { organizer: false });
    try {
      const { eventId } = await playToResult(organizer, invitee, `${PREFIX} tapas`);

      // The winner waits, and is never offered the cancel.
      await organizer.page.goto(`/events/${eventId}`);
      await expect(shown(organizer.page, 'rps-payment-waiting')).toHaveText(
        'Waiting for the other person',
      );
      await expect(organizer.page.getByRole('button', { name: 'Cancel the date' })).toHaveCount(0);

      await invitee.page.goto(`/events/${eventId}`);
      const ask = invitee.page.getByRole('dialog', {
        name: 'You lost — will you pay for the date?',
      });
      await expect(ask).toBeVisible();
      await ask.getByRole('button', { name: 'Cancel the date' }).click();

      await stateBecomes(eventId, 'Cancelled');
      expect(await settlementOf(eventId)).toBeNull();
      await invitee.page.goto(`/events/${eventId}`);
      await expect(invitee.page.getByTestId('rps-payment-dialog')).toHaveCount(0);
    } finally {
      await organizer.context.close();
      await invitee.context.close();
    }
  });

  test('No → the loser picks 70% → the winner confirms the split → Confirmed at 70/30', async ({
    browser,
  }) => {
    test.setTimeout(420_000);
    const organizer = await person(browser, { organizer: true });
    const invitee = await person(browser, { organizer: false });
    try {
      const { eventId } = await playToResult(organizer, invitee, `${PREFIX} noodles`);

      await invitee.page.goto(`/events/${eventId}`);
      const ask = invitee.page.getByRole('dialog', {
        name: 'You lost — will you pay for the date?',
      });
      await ask.getByRole('button', { name: 'No' }).click();

      const choose = invitee.page.getByRole('dialog', { name: 'Choose another split' });
      await expect(choose).toBeVisible({ timeout: 20_000 });
      await choose.getByText('You pay 70% · they pay 30%').click();
      await choose.getByRole('button', { name: 'Propose this split' }).click();
      await expect(shown(invitee.page, 'rps-payment-waiting')).toHaveText(
        'Waiting for the other person',
        { timeout: 20_000 },
      );
      expect((await costShareOf(eventId)).state).toBe('PartiallyAccepted');

      await organizer.page.goto(`/events/${eventId}`);
      const split = organizer.page.getByRole('dialog', { name: 'A split was proposed' });
      await expect(split).toContainText('They pay 70% and you pay 30%.');
      await expect(split.getByRole('button', { name: 'Cancel the date' })).toHaveCount(0);
      await split.getByRole('button', { name: 'Yes' }).click();

      await stateBecomes(eventId, 'Confirmed');
      const settled = await costShareOf(eventId);
      expect(settled.organizerPct).toBe(30);
      expect(settled.shares.find((share) => share.userId === invitee.userId)?.pct).toBe(70);
    } finally {
      await organizer.context.close();
      await invitee.context.close();
    }
  });
});
