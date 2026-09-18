/**
 * P72 acceptance: **mutual like → match → first-move rule → Suggest a Date →
 * prefilled draft** (`DATE-1`, `DATE-4`, `DATE-6`; feature map §15).
 *
 * 1. Two daters in London, each in their own browser context. Date Mode, a
 *    home location, a birthdate and a gender are written the way the P65 suite
 *    writes them, and `people_index` is rebuilt (`seedDaters`).
 * 2. Alice likes Ben in the People deck; Ben likes Alice back and is told it is
 *    a match (`mutual`).
 * 3. `MatchCreatedListener` makes the match from the domain event, a moment
 *    later — the matches page is polled for it.
 * 4. The rule "a woman moves first with a man" (`match.first_move_rules`) makes
 *    Alice the mover: Ben's card says so and his chat is locked with the reason;
 *    Alice's says she moves first, and she writes.
 * 5. Alice presses Suggest a Date and lands on `/events/new?draft=…` naming Ben
 *    (P69's `POST /events/drafts { type: 'date', matchId }`).
 *
 * Needs api-core and its stores; skips with the commands otherwise.
 */

/* oxlint-disable no-await-in-loop -- the match is created by a listener after
   the like commits; the spec polls for it, one reload at a time. */

import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';

import { API_REQUIRED, apiIsUp, freshAccount, registerThroughForm } from './support/api';
import {
  allowDating,
  allowEventCreation,
  cleanUpAccounts,
  cleanUpDaters,
  DATABASE_REQUIRED,
  databaseIsLocal,
  restoreDateEventMatchRule,
  restoreDatingRules,
  seedDaters,
  userIdByDisplayName,
} from './support/fixtures';

const PREFIX = 'p72date';

interface Person {
  readonly context: BrowserContext;
  readonly page: Page;
  readonly userId: string;
  readonly displayName: string;
}

function shown(page: Page, testId: string) {
  return page.getByTestId(testId).filter({ visible: true });
}

async function signUp(browser: Browser, first: string): Promise<Person> {
  const context = await browser.newContext();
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

/** Open the deck until `other` is the card on top (the index rebuild is eventually consistent). */
async function findInDeck(page: Page, other: Person): Promise<void> {
  const deadline = Date.now() + 60_000;
  for (;;) {
    await page.goto('/dating');
    const card = shown(page, 'person-card').filter({ has: page.getByText(other.displayName) });
    if ((await card.count()) > 0) return;
    if (Date.now() > deadline) {
      throw new Error(`${other.displayName} never reached the deck.`);
    }
    await page.waitForTimeout(2_000);
  }
}

/**
 * The match card for `other`, once the listener has made it.
 *
 * Minutes, not seconds: every `@OnDomainEvent` consumer in api-core parks the
 * one shared `streams` connection on a 5 s `XREADGROUP … BLOCK`, one after the
 * other, so with ~45 consumers an event waited 4–6 min locally before
 * `MatchCreatedListener` reads it. Measured at P72; recorded as PRD §12 q432.
 */
async function matchCard(page: Page, other: Person) {
  const deadline = Date.now() + 480_000;
  for (;;) {
    await page.goto('/dating/matches');
    const card = shown(page, 'match-card').filter({ has: page.getByText(other.displayName) });
    if ((await card.count()) > 0) return card;
    if (Date.now() > deadline) throw new Error(`No match with ${other.displayName} appeared.`);
    await page.waitForTimeout(5_000);
  }
}

test.describe('Dating: mutual like to a prefilled Date Event draft', () => {
  test.setTimeout(900_000);

  test.beforeAll(async () => {
    test.skip(!(await apiIsUp()), API_REQUIRED);
    test.skip(!(await databaseIsLocal()), DATABASE_REQUIRED);
  });

  test.afterAll(async () => {
    await restoreDatingRules();
    await restoreDateEventMatchRule();
    await cleanUpAccounts(PREFIX);
    await cleanUpDaters(PREFIX);
  });

  test('like, like back, the rule decides who writes, and a date is suggested', async ({
    browser,
  }) => {
    const alice = await signUp(browser, 'Alice');
    const ben = await signUp(browser, 'Ben');

    await seedDaters(PREFIX, [
      { userId: alice.userId, gender: 'woman' },
      { userId: ben.userId, gender: 'man' },
    ]);
    await allowDating();
    // `event.create.date` and the `date_events` flag, which a date draft needs.
    await allowEventCreation(alice.userId, { dateMode: true });

    try {
      // 1. Alice likes Ben.
      await findInDeck(alice.page, ben);
      // Counted or unlimited, depending on what the local default plan grants.
      await expect(shown(alice.page, 'like-quota')).toContainText(/likes? left|Unlimited likes/u);
      await alice.page.getByRole('button', { name: `Like ${ben.displayName}` }).click();
      await expect(shown(alice.page, 'dating-outcome')).toContainText(
        `You liked ${ben.displayName}.`,
      );

      // 2. Ben likes Alice back — mutual.
      await findInDeck(ben.page, alice);
      await ben.page.getByRole('button', { name: `Like ${alice.displayName}` }).click();
      await expect(shown(ben.page, 'dating-outcome')).toContainText(
        `It's a match with ${alice.displayName}!`,
      );

      // 3–4. The match, and the rule: Alice moves first.
      const bensCard = await matchCard(ben.page, alice);
      await expect(bensCard.getByTestId('first-move')).toHaveText(
        `${alice.displayName} makes the first move.`,
      );
      await expect(bensCard.getByTestId('match-countdown')).toContainText(/left to write first/u);

      await bensCard.getByRole('link', { name: 'Open chat' }).click();
      await ben.page.waitForURL(/\/messages\/[0-9a-f-]{36}$/u);
      await expect(shown(ben.page, 'chat-lock')).toContainText(
        `${alice.displayName} makes the first move.`,
      );
      await expect(ben.page.getByLabel(/your message/iu)).toBeDisabled();

      const alicesCard = await matchCard(alice.page, ben);
      await expect(alicesCard.getByTestId('first-move')).toHaveText('You make the first move.');
      await alicesCard.getByRole('link', { name: 'Open chat' }).click();
      await alice.page.waitForURL(/\/messages\/[0-9a-f-]{36}$/u);
      await expect(shown(alice.page, 'chat-lock')).toHaveCount(0);
      await alice.page.getByLabel(/your message/iu).fill('Hi Ben, dinner this week?');
      await alice.page.getByRole('button', { name: /^send$/iu }).click();
      await expect(alice.page.getByLabel(/your message/iu)).toHaveValue('', { timeout: 30_000 });
      // After a reload, so it is the stored message and not the optimistic bubble.
      await alice.page.reload();
      await expect(alice.page.getByText('Hi Ben, dinner this week?')).toBeVisible();

      // The move is made: Ben's chat opens.
      await ben.page.reload();
      await expect(shown(ben.page, 'chat-lock')).toHaveCount(0);
      await expect(ben.page.getByText('Hi Ben, dinner this week?')).toBeVisible();

      // 5. Suggest a Date → the Date Event form on a draft naming Ben.
      await shown(alice.page, 'match-panel')
        .getByRole('button', { name: 'Suggest a Date' })
        .click();
      await alice.page.waitForURL(/\/events\/new\?draft=[0-9a-f-]{36}$/u);
      await expect(shown(alice.page, 'draft-match')).toHaveText(`A date with ${ben.displayName}`);
    } finally {
      await alice.context.close();
      await ben.context.close();
    }
  });
});
