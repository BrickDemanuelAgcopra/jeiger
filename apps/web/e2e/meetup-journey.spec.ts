/**
 * **PRD §7.2 end to end** — Product → Meetup Event → counter-proposal loop →
 * Confirmed (P57 · TASK-057; PDD §18 "E2E", §8.1, §8.2, §8.3).
 *
 * Phase 2 shipped this flow across six prompts and nothing ever walked it. P52
 * covers §7.2 steps 1–2 (the form, and a custom share outside the steps) and
 * P53 covers the counter-proposal loop — but for a **Date Event with one
 * invitee**, where there is only ever one answer to collect and the event goes
 * straight from `Sent` to `Confirmed`. The state `PartiallyAccepted` exists for
 * the case with more than one participant, and until this spec nothing in any
 * browser had ever produced it.
 *
 * Three people in three browser contexts, against the real API, PostgreSQL,
 * Redis, Cassandra and OpenSearch, following §7.2's five steps in order:
 *
 * 1. **Create Event ▸ Create Meetup Event from a product card**, two participants
 *    (§7.2 step 1).
 * 2. **Equal split**, and the apportionment table totals 100% — 34 / 33 / 33
 *    over the organizer and both guests, because `EQUAL` is a largest-remainder
 *    split and is not held to `costshare.pct_steps` (§7.2 step 2; q234).
 * 3. **Invitations sent; each participant answers differently** — Sam approves
 *    by link, Alex counter-proposes a share (§7.2 step 3).
 * 4. **The organizer reviews the responses**: rejects round 1, Alex counters
 *    again, the organizer approves round 2 (§7.2 step 4).
 * 5. **Sent → Partially accepted → Confirmed** (§7.2 step 5).
 *
 * ## The part of §7.2 that only a percentage counter-proposal reaches
 *
 * Step 4's "accepts or rejects counter-proposals" is not symmetric between the
 * three things a participant may counter. Approving a **time** or a **venue**
 * moves the event and merely *tells* whoever had already accepted. Approving a
 * **share** re-apportions the rest of the bill over everybody else — and
 * anybody whose share moved is **put back to `Invited` with a fresh link**,
 * because an acceptance of 33% is not an acceptance of 39%
 * (`reapportionForCounter`; `proposal-decision.service.ts`).
 *
 * So this journey counters with a percentage, and the event goes
 * `PartiallyAccepted` → (Alex accepted, Sam re-invited) `PartiallyAccepted` →
 * `Confirmed` only once Sam approves the **new** terms. That is the rule the
 * whole cost-share module exists for, and it had never been executed through
 * the pages a person actually uses.
 *
 * ## What the fixtures do by SQL, and why
 *
 * The same four things P52 and P53 establish, each an operator's or another
 * prompt's decision rather than anything this spec is about: the listing and
 * its index document, the plan cells that let an account create an event, the
 * `masonry_home_v2` rollout (the card this journey starts from is on the home
 * feed), and **the links** — the API mails the plaintext token and keeps only
 * its SHA-256, so `plantInvitationLink` plants a token of the minted shape,
 * which is what receiving the message achieves. It is planted again after every
 * re-issue, which also proves each page answers the *current* link.
 */

/* oxlint-disable no-await-in-loop -- every loop here drives ONE page or one
   person in sequence; `Promise.all` would race two `goto`s against the same tab
   and two form submissions against the same event row. The same reason
   `events.spec.ts` and `invitations.spec.ts` give. */

import { expect, test, type Browser, type Page } from '@playwright/test';

import { API_REQUIRED, apiIsUp, freshAccount, registerThroughForm } from './support/api';
import {
  allowEventCreation,
  cleanUp,
  cleanUpAccounts,
  cleanUpEvents,
  clearFeedOrderCache,
  DATABASE_REQUIRED,
  databaseIsLocal,
  enableFlag,
  makeVenue,
  plantInvitationLink,
  restoreDateEventMatchRule,
  seedListing,
  userIdByDisplayName,
  type SeededListing,
} from './support/fixtures';
import { pickCreateEvent } from './support/card-menu';

const PREFIX = 'p57meetup';
const SAM = 'Sam';
const ALEX = 'Alex';

let listing: SeededListing;

/**
 * A test id on the page the person is looking at. Next keeps the route they
 * navigated away from mounted and hidden, so the edit form's badge is still in
 * the DOM beside the event page's after a redirect (P52's note).
 */
function shown(page: Page, testId: string) {
  return page.getByTestId(testId).filter({ visible: true });
}

function daysAhead(days: number): string {
  return new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
}

/** One participant's row on the organizer's response console. */
function rowFor(page: Page, name: string) {
  return page.getByTestId('response-row').filter({ visible: true, hasText: name });
}

async function newPerson(browser: Browser): Promise<Page> {
  const context = await browser.newContext();
  return context.newPage();
}

async function signUp(page: Page, options: { organizer: boolean }): Promise<string> {
  const account = freshAccount();
  account.displayName = `${PREFIX} ${account.displayName}`;
  await registerThroughForm(page, account);
  const userId = await userIdByDisplayName(account.displayName);
  if (options.organizer) await allowEventCreation(userId, { dateMode: false });
  return userId;
}

/** Open the counter panel, propose a share, send. */
async function counterProposeShare(page: Page, pct: number): Promise<void> {
  const answer = page.getByRole('form', { name: 'Answer the invitation' });
  await answer.getByRole('button', { name: 'Counter-propose' }).click();
  await answer.getByLabel('Your share').selectOption({ label: `${pct}%` });
  await answer.getByRole('button', { name: 'Send counter-proposal' }).click();
}

test.describe('PRD §7.2 — product → Meetup Event → counter-proposal loop (P57)', () => {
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
    // Left enabled deliberately: restoring the shipped default would silently
    // un-roll-out the home feed on a staging environment (P41b, PRD §12 q216).
    await enableFlag('masonry_home_v2');
    await clearFeedOrderCache();
  });

  test.afterAll(async () => {
    if (!(await databaseIsLocal())) return;
    await cleanUpEvents(PREFIX);
    await cleanUp(PREFIX);
    await cleanUpAccounts(PREFIX);
    await restoreDateEventMatchRule();
  });

  test('product card → Meetup Event → two participants → approve, counter, reject, counter, approve → Confirmed', async ({
    page: organizer,
    browser,
  }) => {
    test.setTimeout(420_000);
    await signUp(organizer, { organizer: true });

    /* --- §7.2 step 1: Create Event ▸ Create Meetup Event from the card ------ */
    await organizer.goto('/');
    const card = organizer.getByRole('article').filter({ hasText: listing.productName }).first();
    await card.getByRole('button', { name: `More actions for ${listing.productName}` }).click();
    await pickCreateEvent(organizer, 'Create Meetup Event');
    await organizer.waitForURL(/\/events\/new\?draft=/u);

    await organizer.getByLabel('Title').fill(`${PREFIX} supper club`);
    await organizer.getByRole('button', { name: 'Continue' }).click();
    await organizer.waitForURL(/\/events\/[0-9a-f-]{36}\/edit$/u);
    const eventId = /\/events\/([0-9a-f-]{36})\/edit$/u.exec(organizer.url())?.[1] ?? '';
    expect(eventId).not.toBe('');

    const details = organizer.getByRole('form', { name: 'Event details' });
    await details.getByLabel('Date').fill(daysAhead(10));
    await details.getByLabel('Start time').fill('19:00');
    await details.getByLabel('Duration (minutes)').fill('120');
    await details.getByLabel('Time zone').selectOption('Europe/London');
    await details.getByRole('button', { name: 'Save details' }).click();
    await expect(details.getByText('Details saved.')).toBeVisible();

    const stamp = Date.now();
    for (const [name, local] of [
      [SAM, 'sam'],
      [ALEX, 'alex'],
    ] as const) {
      const add = organizer.getByRole('form', { name: 'Add a participant' });
      await add.getByLabel('Name').fill(name);
      await add.getByLabel('Email').fill(`p57-${local}-${stamp}@example.test`);
      await add.getByRole('button', { name: 'Add participant' }).click();
      await expect(
        organizer.getByRole('list', { name: 'Participants' }).getByText(name, { exact: true }),
      ).toBeVisible();
    }

    /* --- §7.2 step 2: Equal split, and the table totals 100% ---------------- */
    const costShare = organizer.getByRole('form', { name: 'Cost sharing' });
    await costShare.getByLabel('How is the cost shared?').selectOption({ label: 'Equal split' });
    /*
     * The organizer states the cost, and on this event they have to.
     *
     * `sendableCost` refuses a send whose estimate is **incomplete** and has no
     * other costs stated (an override before TASK-230): a share of a number the platform could not work out is not a
     * number anybody agreed to. An event made from a product card carries that
     * product as its Theme, and a price line the estimator cannot use makes the
     * estimate incomplete — which is why P53's Date Event, created from an
     * empty form with no theme at all, sends without this and this one does
     * not. The form says so and offers the field; typing in it is what a person
     * does, and it exercises `CS-3`'s other costs on the way.
     */
    // TASK-230: the total is the Theme product (£12.50) plus the other costs,
    // so 77.50 keeps the £90.00 these amounts were written for.
    await costShare.getByLabel(/^Other costs/u).fill('77.50');
    await costShare.getByRole('button', { name: 'Save cost sharing' }).click();
    await expect(costShare.getByText('Cost sharing saved.')).toBeVisible();
    /**
     * §7.2 step 2's "apportionment table validates sum = 100%": for `EQUAL` the
     * server computes it, so the table shows the shares and **no total row** —
     * `share-sum` is drawn only under Custom %, the one scheme whose sum a
     * person can get wrong. The evidence here is the three shares themselves:
     * largest remainder over three parties, the leftover point to the organizer.
     */
    await expect(costShare.getByTestId('share-sum')).toHaveCount(0);
    await expect(costShare.getByRole('row', { name: /^Organizer/u })).toContainText('34');
    await expect(costShare.getByRole('row', { name: new RegExp(SAM, 'u') })).toContainText('33');
    await expect(costShare.getByRole('row', { name: new RegExp(ALEX, 'u') })).toContainText('33');

    /* --- §7.2 step 3: invitations sent -------------------------------------- */
    const send = organizer.getByRole('form', { name: 'Send invitations' });
    // Nothing is outstanding; the checklist is `sendReadiness()`, and a
    // disabled button with no list would be the form disagreeing with itself.
    await expect(shown(organizer, 'send-missing')).toHaveCount(0);
    await send.getByRole('button', { name: 'Send invitations' }).click();
    await organizer.waitForURL(new RegExp(`/events/${eventId}$`, 'u'));
    await expect(shown(organizer, 'event-state')).toHaveText('Sent');

    await organizer.goto(`/events/${eventId}/responses`);
    for (const name of [SAM, ALEX]) {
      await expect(rowFor(organizer, name).getByTestId('participant-status')).toHaveText('Invited');
      await expect(rowFor(organizer, name).getByTestId('rounds-used')).toHaveText('Round 0 of 3');
    }

    /* --- Sam approves by link → Partially accepted -------------------------- */
    const samLink = await plantInvitationLink(eventId, SAM);
    const sam = await newPerson(browser);
    await sam.goto(`/i/${eventId}?t=${samLink.token}`);
    await expect(sam.getByRole('heading', { level: 1 })).toHaveText(`${PREFIX} supper club`);
    await expect(sam.getByText('Equal split')).toBeVisible();
    await sam
      .getByRole('form', { name: 'Answer the invitation' })
      .getByRole('button', { name: 'Approve' })
      .click();
    await sam.waitForURL(
      new RegExp(`/i/${eventId}/answered\\?answer=approve&state=PartiallyAccepted$`, 'u'),
    );
    await expect(sam.getByRole('heading', { level: 1 })).toHaveText('You approved.');

    await organizer.reload();
    await expect(shown(organizer, 'event-state')).toHaveText('Partially accepted');
    await expect(rowFor(organizer, SAM).getByTestId('participant-status')).toHaveText('Accepted');

    /* --- Alex counter-proposes a share (round 1) ---------------------------- */
    const alexFirst = await plantInvitationLink(eventId, ALEX);
    const alex = await newPerson(browser);
    await alex.goto(`/i/${eventId}?t=${alexFirst.token}`);
    await counterProposeShare(alex, 20);
    await alex.waitForURL(new RegExp(`/i/${eventId}/answered\\?answer=counter`, 'u'));
    await expect(alex.getByRole('heading', { level: 1 })).toHaveText('Counter-proposal sent.');

    /* --- §7.2 step 4: the organizer rejects round 1 ------------------------- */
    await organizer.reload();
    const firstCard = rowFor(organizer, ALEX).getByTestId('counter-card');
    await expect(rowFor(organizer, ALEX).getByTestId('participant-status')).toHaveText(
      'Counter-proposed',
    );
    await expect(firstCard).toContainText('Counter-proposal · round 1 of 3');
    await expect(firstCard).toContainText('20%');
    await firstCard.getByRole('button', { name: 'Reject' }).click();
    await organizer.waitForURL(/\?decided=rejected_new_round$/u);
    await expect(rowFor(organizer, ALEX).getByTestId('participant-status')).toHaveText('Invited');
    await expect(rowFor(organizer, ALEX).getByTestId('rounds-used')).toHaveText('Round 1 of 3');
    // Rejecting one participant's round leaves the other's acceptance alone.
    await expect(rowFor(organizer, SAM).getByTestId('participant-status')).toHaveText('Accepted');
    await expect(shown(organizer, 'event-state')).toHaveText('Partially accepted');

    /* --- Alex counters again (round 2), and the organizer approves ---------- */
    const alexSecond = await plantInvitationLink(eventId, ALEX);
    await alex.goto(`/i/${eventId}?t=${alexSecond.token}`);
    await counterProposeShare(alex, 20);
    await alex.waitForURL(new RegExp(`/i/${eventId}/answered\\?answer=counter`, 'u'));

    await organizer.goto(`/events/${eventId}/responses`);
    const secondCard = rowFor(organizer, ALEX).getByTestId('counter-card');
    await expect(secondCard).toContainText('Counter-proposal · round 2 of 3');
    await secondCard.getByRole('button', { name: 'Approve' }).click();
    await organizer.waitForURL(/\?decided=approved$/u);
    await expect(shown(organizer, 'decision-outcome')).toContainText('Counter-proposal approved.');
    await expect(rowFor(organizer, ALEX).getByTestId('participant-status')).toHaveText('Accepted');

    /**
     * The rule this journey exists for: Alex's 20% moved the other two, so Sam
     * — who had accepted 33% — is back to `Invited` with a fresh link, and the
     * event is **not** Confirmed. 80 points over the organizer's 34 and Sam's
     * 33 is 41 / 39 by largest remainder.
     */
    await expect(rowFor(organizer, SAM).getByTestId('participant-status')).toHaveText('Invited');
    await expect(shown(organizer, 'event-state')).toHaveText('Partially accepted');

    /*
     * Sam's first link is dead, and the page says **not found** rather than
     * already answered — which is the right of the two. A re-invitation mints a
     * fresh token and replaces the stored hash, so the old one is no longer a
     * token this event ever issued; it was not spent, it was superseded.
     */
    await sam.goto(`/i/${eventId}?t=${samLink.token}`);
    await expect(sam.getByTestId('invitation-not_found')).toBeVisible();

    /* --- §7.2 step 5: Sam approves the new terms → Confirmed ---------------- */
    const samSecond = await plantInvitationLink(eventId, SAM);
    await sam.goto(`/i/${eventId}?t=${samSecond.token}`);
    await expect(sam.getByRole('table')).toContainText('39');
    await sam
      .getByRole('form', { name: 'Answer the invitation' })
      .getByRole('button', { name: 'Approve' })
      .click();
    await sam.waitForURL(
      new RegExp(`/i/${eventId}/answered\\?answer=approve&state=Confirmed$`, 'u'),
    );

    await organizer.goto(`/events/${eventId}/responses`);
    await expect(shown(organizer, 'event-state')).toHaveText('Confirmed');
    for (const name of [SAM, ALEX]) {
      await expect(rowFor(organizer, name).getByTestId('participant-status')).toHaveText(
        'Accepted',
      );
      // Nothing left to decide or re-send on a confirmed event.
      await expect(rowFor(organizer, name).getByRole('button')).toHaveCount(0);
    }

    await organizer.goto(`/events/${eventId}`);
    await expect(shown(organizer, 'event-state')).toHaveText('Confirmed');

    await sam.context().close();
    await alex.context().close();
  });

  /*
   * TASK-143 (PRD §12 q1237, owner D2). On prod the owner chose the cost share
   * before inviting anybody and was refused (`party_count`, event 41b0fa11).
   * Equal now saves with nobody on the list, a planned headcount says what it
   * comes to per person, the Send checklist asks for somebody to invite, and
   * once two people are added the event sends — split over them, not the plan.
   */
  test('cost share saved before anybody is invited → add two → send (TASK-143)', async ({
    page: organizer,
  }) => {
    test.setTimeout(240_000);
    await signUp(organizer, { organizer: true });

    await organizer.goto('/');
    const card = organizer.getByRole('article').filter({ hasText: listing.productName }).first();
    await card.getByRole('button', { name: `More actions for ${listing.productName}` }).click();
    await pickCreateEvent(organizer, 'Create Meetup Event');
    await organizer.waitForURL(/\/events\/new\?draft=/u);
    await organizer.getByLabel('Title').fill(`${PREFIX} plan first`);
    await organizer.getByRole('button', { name: 'Continue' }).click();
    await organizer.waitForURL(/\/events\/[0-9a-f-]{36}\/edit$/u);
    const eventId = /\/events\/([0-9a-f-]{36})\/edit$/u.exec(organizer.url())?.[1] ?? '';

    const details = organizer.getByRole('form', { name: 'Event details' });
    await details.getByLabel('Date').fill(daysAhead(12));
    await details.getByLabel('Start time').fill('19:00');
    await details.getByLabel('Duration (minutes)').fill('120');
    await details.getByLabel('Time zone').selectOption('Europe/London');
    await details.getByRole('button', { name: 'Save details' }).click();
    await expect(details.getByText('Details saved.')).toBeVisible();

    /* Nobody invited yet: Equal, a stated cost and a planned headcount save. */
    const costShare = organizer.getByRole('form', { name: 'Cost sharing' });
    await costShare.getByLabel('How is the cost shared?').selectOption({ label: 'Equal split' });
    // TASK-230: the total is the Theme product (£12.50) plus the other costs,
    // so 77.50 keeps the £90.00 these amounts were written for.
    await costShare.getByLabel(/^Other costs/u).fill('77.50');
    await costShare.getByTestId('planned-headcount').fill('3');
    // 90.00 over three, 34% / 33% / 33%: what Send would bill. The currency is
    // the region's, so only the amounts are pinned.
    await expect(costShare.getByTestId('per-person-estimate')).toHaveText(
      /^About \D*29\.70 each for 3 people; your share is \D*30\.60\.$/u,
    );
    await costShare.getByRole('button', { name: 'Save cost sharing' }).click();
    await expect(costShare.getByText('Cost sharing saved.')).toBeVisible();
    await expect(costShare.getByTestId('share-errors')).toHaveCount(0);
    await expect(costShare.getByTestId('planned-headcount')).toHaveValue('3');

    /* The Send checklist, not an error, says who is missing. */
    await expect(shown(organizer, 'send-missing')).toContainText('Add someone to invite.');

    const stamp = Date.now();
    for (const [name, local] of [
      [SAM, 'sam'],
      [ALEX, 'alex'],
    ] as const) {
      const add = organizer.getByRole('form', { name: 'Add a participant' });
      await add.getByLabel('Name').fill(name);
      await add.getByLabel('Email').fill(`p132-${local}-${stamp}@example.test`);
      await add.getByRole('button', { name: 'Add participant' }).click();
      await expect(
        organizer.getByRole('list', { name: 'Participants' }).getByText(name, { exact: true }),
      ).toBeVisible();
    }

    await expect(costShare.getByRole('row', { name: /^Organizer/u })).toContainText('34');
    await expect(shown(organizer, 'send-missing')).toHaveCount(0);
    const send = organizer.getByRole('form', { name: 'Send invitations' });
    await send.getByRole('button', { name: 'Send invitations' }).click();
    await organizer.waitForURL(new RegExp(`/events/${eventId}$`, 'u'));
    await expect(shown(organizer, 'event-state')).toHaveText('Sent');
  });
});
