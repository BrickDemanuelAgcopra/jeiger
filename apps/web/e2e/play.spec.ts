/**
 * P62 acceptance: **two browsers complete a Rock-Paper-Scissors match, and
 * reduced motion renders the 2D arena** (`RPS-2`, `RPS-3`, `RPS-5`, `RPS-6`;
 * PDD §9.2, §9.3; PRD §7.1 steps 1–6 on the web).
 *
 * 1. The organizer sends a Date Event under the RPS Challenge to an invitee
 *    who has an account (P61: a challenge goes only to an account, q348).
 * 2. The invitee accepts in-app; `RpsChallengeListener` creates the game and
 *    opens cycle 1 (q341, q349).
 * 3. Both open `/play/{gameId}` in their own browser context and join the
 *    room. Each move is a commit on the API and a nudge to the room (ADR-067);
 *    the reveal is answered when the room asks; the result sheet names what
 *    the **server** decided.
 * 4. Best of three: two cycles, and the loser is told the bill is theirs
 *    (`RPS-5`).
 * 5. A context with `prefers-reduced-motion: reduce` sees the 2D arena and no
 *    canvas (`rps.render_mode`'s accessibility fallback, PDD §9.3).
 *
 * The spec never states which hand beats which; it asserts the sentence the
 * sheet shows, which is the server's outcome in words.
 *
 * Needs api-core, its stores **and the game server** (`GAME_SERVER_REQUIRED`);
 * skips with the commands otherwise, like every other spec here.
 */

/* oxlint-disable no-await-in-loop -- two pages are driven one after the other on purpose:
   the second player's assertion is what proves the first player's move reached the room. */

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
  DATABASE_REQUIRED,
  databaseIsLocal,
  disableFlag,
  enableFlag,
  gameIdByEvent,
  linkParticipantToAccount,
  participantIdByName,
  plantBanter,
  restoreDateEventMatchRule,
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

const PREFIX = 'p62play';
const INVITEE = 'Riley';
/** P84c's trash-talk line, planted rather than generated — see the assertion. */
const BANTER = 'Two for two. Somebody is reading the other one like a menu.';

function shown(page: Page, testId: string) {
  return page.getByTestId(testId).filter({ visible: true });
}

function daysAhead(days: number): string {
  return new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
}

async function signUp(
  page: Page,
  options: { organizer: boolean },
): Promise<{ userId: string; displayName: string }> {
  const account = freshAccount();
  account.displayName = `${PREFIX} ${account.displayName}`;
  await registerThroughForm(page, account);
  const userId = await userIdByDisplayName(account.displayName);
  if (options.organizer) await allowEventCreation(userId, { dateMode: true });
  return { userId, displayName: account.displayName };
}

/** P52's form under the RPS Challenge, to an invitee with an account. Answers the event id. */
async function sendChallenge(page: Page, title: string, inviteeUserId: string): Promise<string> {
  await page.goto('/events/new');
  // With one kind to offer the form states it; with several it asks.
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
  await add.getByLabel('Email').fill(`p62-riley-${Date.now()}@example.test`);
  await add.getByRole('button', { name: 'Add participant' }).click();
  await expect(
    page.getByRole('list', { name: 'Participants' }).getByText(INVITEE, { exact: true }),
  ).toBeVisible();
  // No identity port links an address to an account yet (PRD §12 q247, q348).
  await linkParticipantToAccount(await participantIdByName(eventId, INVITEE), inviteeUserId);
  await page.reload();
  await expect(
    page.getByRole('list', { name: 'Participants' }).getByText(INVITEE, { exact: true }),
  ).toBeVisible();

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

async function newPerson(browser: Browser): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext();
  return { context, page: await context.newPage() };
}

/** Open the arena and wait for the room to be joined. */
async function openArena(page: Page, gameId: string): Promise<void> {
  await page.goto(`/play/${gameId}`);
  await expect(shown(page, 'play-arena')).toBeVisible();
  await expect(shown(page, 'play-arena')).toHaveAttribute('data-room-status', 'connected', {
    timeout: 20_000,
  });
}

/**
 * Pick a signal and seal it. The panel is the same DOM in both arenas, and the
 * pick is made the way a keyboard user makes it: focus the tile, press Space.
 * (The tile's painted face sits over the radio, so a pointer click lands on it.)
 */
async function commit(page: Page, hand: 'rock' | 'paper' | 'scissors'): Promise<void> {
  const tile = page.getByRole('radio', { name: `Pick ${hand}` });
  await tile.focus();
  await page.keyboard.press('Space');
  await expect(tile).toBeChecked();
  await page.getByRole('button', { name: `Commit ${hand}` }).click();
  // Accepted: the button reads "Committed" — or, when this commit completed the
  // cycle, the room has already moved on and the button is gone with it.
  await expect(page.getByRole('button', { name: `Commit ${hand}` })).toHaveCount(0);
  await expect(page.getByTestId('rps-send-error')).toHaveCount(0);
}

test.describe('the RPS arena (P62)', () => {
  test.describe.configure({ mode: 'serial' });

  test.beforeAll(async () => {
    test.skip(!(await apiIsUp()), API_REQUIRED);
    test.skip(!(await databaseIsLocal()), DATABASE_REQUIRED);
    themeMinimumBefore = await setGlobalConfig(THEME_MINIMUM, 0);
    themeMinimumSet = true;
    test.skip(!(await gameServerIsUp()), GAME_SERVER_REQUIRED);
    await cleanUpEvents(PREFIX);
  });

  test.afterAll(async () => {
    if (!(await databaseIsLocal())) return;
    if (themeMinimumSet) await restoreGlobalConfig(THEME_MINIMUM, themeMinimumBefore);
    await cleanUpEvents(PREFIX);
    await cleanUpAccounts(PREFIX);
    await disableFlag('date_events');
    await disableFlag('rps_challenge');
    await disableFlag('rps_trash_talk');
    await restoreDateEventMatchRule();
  });

  test('two browsers play a best-of-three to a result; reduced motion draws the 2D arena', async ({
    page: organizer,
    browser,
  }) => {
    test.setTimeout(420_000);

    /* --- Two accounts, one challenge (RPS-1, P61) ----------------------------- */
    const host = await signUp(organizer, { organizer: true });
    const invitee = await newPerson(browser);
    const guest = await signUp(invitee.page, { organizer: false });
    const eventId = await sendChallenge(organizer, `${PREFIX} ramen`, guest.userId);

    /* --- The invitee accepts in-app; the game is created (q341, q349) -------- */
    await invitee.page.goto(`/events/${eventId}/invitation`);
    await expect(invitee.page.getByTestId('invitation-status')).toHaveText(
      'Your answer so far: Invited',
    );
    await invitee.page.getByRole('button', { name: 'Approve' }).click();
    await invitee.page.waitForURL(new RegExp(`/events/${eventId}/invitation\\?answered=`, 'u'));
    const gameId = await gameIdByEvent(eventId);

    /* --- Both join the room (RPS-2) ------------------------------------------ */
    await openArena(organizer, gameId);
    await openArena(invitee.page, gameId);
    await expect(shown(organizer, 'play-event-title')).toHaveText(`${PREFIX} ramen`);
    // The organizer sees the invitee as they named them; the invitee sees the
    // organizer as the invitation names them (the content service's answer,
    // which is not this page's to improve).
    await expect(organizer.getByText(INVITEE, { exact: true }).first()).toBeVisible();
    await expect(
      invitee.page
        .getByText(`${host.displayName} · you`)
        .or(invitee.page.getByText('picking…').first()),
    ).toBeVisible();
    // The HUD shows the room's word on the opponent, not a guess.
    await expect(organizer.getByText('connected', { exact: true })).toBeVisible();
    await expect(invitee.page.getByText('connected', { exact: true })).toBeVisible();
    await expect(organizer.getByTestId('rps-ring')).toBeVisible();

    /* --- Cycle 1: commit on the API, reveal when the room asks (RPS-6) ------- */
    await commit(organizer, 'rock');
    // A move never costs the socket: the room re-reads, it does not reconnect.
    await expect(shown(organizer, 'play-arena')).toHaveAttribute('data-room-status', 'connected');
    // The opponent's seal is visible, its content is not.
    await expect(invitee.page.getByText('committed', { exact: true })).toBeVisible({
      timeout: 20_000,
    });
    await commit(invitee.page, 'scissors');
    for (const page of [organizer, invitee.page]) {
      // oxlint-disable-next-line no-await-in-loop -- two pages, on purpose
      await expect(page.getByRole('dialog')).toContainText('Rock crushes scissors.', {
        timeout: 20_000,
      });
    }

    /* --- P84e · the trash-talk line arrives *after* its cycle (AI-1) --------- */
    /*
     * Planted, not generated: this repository has no vendor credential, so
     * `RpsBanterService` would answer `unavailable`. What the arena owes is the
     * read — that a line stored against a cycle reaches the player watching it,
     * attributed as the commentator's rather than as the opponent's (q340).
     *
     * The timing is the point and is the real one. A line may only exist on a
     * **resolved** cycle (`rps_cycles_banter_resolved_check`), and the job that
     * writes it runs after the decision commits — so the `cycle_resolved`
     * message that opened this sheet went out before there was one. The room
     * learns it on its next read and fills it into the cycle that has none
     * (ADR-098's one one-way exception), and `toViewState` takes the announced
     * cycle's line from the record when the announcement carried none.
     *
     * The organizer's commit in cycle 2 is what makes the room re-read: a move
     * is a nudge (ADR-067). The invitee, whose sheet is still open on cycle 1,
     * is the reader.
     */
    await enableFlag('rps_trash_talk');
    expect(await plantBanter(gameId, 1, BANTER)).toBe(1);

    await organizer.getByTestId('rps-next-cycle').click();
    await expect(organizer.getByRole('dialog')).toHaveCount(0);

    /* --- Cycle 2: the match is decided and bound (RPS-3, RPS-5) -------------- */
    await commit(organizer, 'paper');

    await expect(invitee.page.getByRole('dialog')).toContainText(BANTER, { timeout: 30_000 });
    // Labelled, and shown to a seat that did not write it.
    await expect(invitee.page.locator('[data-slot="rps-banter"]')).toContainText('commentary');

    await invitee.page.getByTestId('rps-next-cycle').click();
    await expect(invitee.page.getByRole('dialog')).toHaveCount(0);
    await expect(organizer.getByText('1 – 0')).toBeVisible();
    await expect(invitee.page.getByText('0 – 1')).toBeVisible();

    await commit(invitee.page, 'rock');
    await expect(organizer.getByRole('dialog')).toContainText(`${INVITEE} lost the match.`, {
      timeout: 20_000,
    });
    await expect(invitee.page.getByRole('dialog')).toContainText('You lost the match.', {
      timeout: 20_000,
    });
    await expect(invitee.page.getByRole('dialog')).toContainText('100%');
    await expect(organizer.getByRole('dialog')).toContainText('0%');

    /* --- Reduced motion: the 2D arena, no canvas (PDD §9.3) ------------------ */
    // Leave the room with consent first (the arena unmounts on navigation), so
    // the seat is free rather than held for the reconnection window.
    await organizer.goto('/');
    const calm = await browser.newContext({
      reducedMotion: 'reduce',
      storageState: await organizer.context().storageState(),
    });
    const calmPage = await calm.newPage();
    await calmPage.goto(`/play/${gameId}`);
    await expect(shown(calmPage, 'play-arena')).toHaveAttribute('data-render-mode', '2d');
    expect(await calmPage.locator('canvas').count()).toBe(0);
    await expect(calmPage.getByRole('dialog')).toContainText(`${INVITEE} lost the match.`);
    await calm.close();

    await invitee.context.close();
  });

  test('a signed-out visitor following the Play link is asked to sign in, and comes back', async ({
    page,
  }) => {
    const gameId = '11111111-2222-4333-8444-555555555555';
    await page.goto(`/play/${gameId}`);
    await expect(page.getByTestId('play-signed-out')).toBeVisible();
    await expect(page.getByRole('link', { name: 'Sign in to play' })).toHaveAttribute(
      'href',
      `/login?next=${encodeURIComponent(`/play/${gameId}`)}`,
    );
  });
});
