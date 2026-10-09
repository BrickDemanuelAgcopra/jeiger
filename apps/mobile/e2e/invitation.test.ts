/**
 * The acceptance journey: **open an invitation link → counter-propose →
 * organizer approves** (`P56 · TASK-056`; `CS-4`, `CS-5`, `CS-6`).
 *
 * ## What this proves that a unit test cannot
 *
 * The invitation link is the one JEIGER journey where the *operating system* is
 * part of the path. A universal link is handed to the app by iOS or Android
 * before any JavaScript of ours runs; the token arrives as a query parameter on
 * a cold start; the app has to route it, read it without sending the session,
 * and answer with the token in the body. None of that is reachable by calling a
 * function — `test/invitation-link.test.ts` covers the parsing and the refusal
 * mapping, and this covers the parts that only exist once a phone is running
 * the app and the OS has opened it.
 *
 * ## API-assisted, because the message cannot be read
 *
 * `e2e/support/fixtures.ts` builds the organizer, the event, the invitee and
 * the send **through the API**, so every `can()` decision and every lock on the
 * way is the real one. It then plants a link, because `mintInvitationToken`
 * stores only a SHA-256 and no route will ever hand a token back — the same
 * stand-in `apps/web`'s invitation spec makes.
 *
 * The organizer's half of the journey is driven through the app too: the
 * responses console is the screen `CS-6` is about, so approving through it is
 * the assertion, not a shortcut through the API.
 *
 * ## Selectors are `testID`s, never copy
 *
 * Matching on visible text makes a copy change a failing test, which is how a
 * suite stops being run.
 *
 * ## Status: executed (P75)

4/4 on Android at the Phase 3 gate, after the fixture gained Date Mode and the
match-rule stand-in, and the spec learned Android's two picker dialogs.

## (Historical) written, not executed
 *
 * This suite has **not** been run, for the reason `.detoxrc.cjs` sets out at
 * length: Detox's Android side needs an instrumentation runner registered in
 * the generated `android/` project, which needs a config plugin to survive
 * `expo prebuild`, and `@config-plugins/detox@11.0.0` is still published for
 * `expo@^53` — three majors behind SDK 57 (checked again at P56). `TASK-057`,
 * the Phase-2 quality gate, owns running it; PRD §12 carries the gap.
 */

import { by, device, element, expect as detoxExpect, waitFor } from 'detox';

import {
  allowDateEventWithoutMatch,
  allowEventCreation,
  cleanUpEvent,
  freshOrganizer,
  pendingRoundId,
  restoreDateEventMatchRule,
  sentDateEvent,
  stackIsReady,
  STACK_REQUIRED,
  type Organizer,
  type SentEvent,
} from './support/fixtures';

/** Long enough for a cold start plus a round trip on a slow emulator. */
const TIMEOUT = 30_000;

const INVITEE = 'Pat';

describe('invitation link → counter-propose → organizer approves', () => {
  let organizer: Organizer;
  let sent: SentEvent;
  let ready = false;

  beforeAll(async () => {
    ready = await stackIsReady();
    if (!ready) return;
    organizer = await freshOrganizer('detox-organizer');
    // P75's first run: a Date Event is a Date Mode capability (PDD §6 step 3)
    // and its invitee here is an address, which the match rule refuses — the
    // two stand-ins `play.test.ts` makes, missing here since P56.
    await allowEventCreation(organizer, { dateMode: true });
    await allowDateEventWithoutMatch();
    sent = await sentDateEvent(organizer, INVITEE);
  });

  afterAll(async () => {
    if (!ready) return;
    await cleanUpEvent(sent.eventId);
    await restoreDateEventMatchRule();
  });

  /*
   * A skip rather than a failure when the stack is not up: this suite is about
   * the app, and "the developer has not started Postgres" is not a defect in
   * it. The message says exactly what to start.
   */
  const itWhenReady = (name: string, body: () => Promise<void>): void => {
    it(name, async () => {
      if (!ready) {
        console.warn(`Skipped: ${name}\n${STACK_REQUIRED}`);
        return;
      }
      await body();
    });
  };

  itWhenReady('opens the link the OS hands the app, signed out', async () => {
    /*
     * `delete: true` wipes the app's data, which is what makes the run
     * repeatable *and* is the point of this step: the recipient of a mailed
     * link is a visitor, and the screen must work with no session in the
     * keychain at all.
     *
     * `url` is how Detox reproduces the OS opening a universal link on a cold
     * start — the case where the token arrives before the router has mounted.
     */
    await device.launchApp({
      delete: true,
      newInstance: true,
      url: `https://jeiger.com/i/${sent.eventId}?t=${sent.token}`,
      permissions: { notifications: 'YES' },
    });

    await waitFor(element(by.id('invitation-screen')))
      .toBeVisible()
      .withTimeout(TIMEOUT);

    // The invitation was read without a session, so its details are on screen.
    await detoxExpect(element(by.id('invitation-summary'))).toBeVisible();
    await detoxExpect(element(by.id('invitation-cost-share'))).toBeVisible();
    // Reading never spends the link: the answer is still open.
    await detoxExpect(element(by.id('invitation-approve'))).toBeVisible();
  });

  itWhenReady('counter-proposes a different time, in the event’s zone', async () => {
    await element(by.id('invitation-counter')).tap();
    await waitFor(element(by.id('counter-when')))
      .toBeVisible()
      .withTimeout(TIMEOUT);

    /*
     * The native picker, not a text field. `counter-when-date` opens the
     * platform's date dialog and the field converts the six numbers it answers
     * with from the *event's* zone — which is the part a simulator running UTC
     * would never catch failing.
     */
    await element(by.id('counter-when-date')).tap();
    if (device.getPlatform() === 'android') {
      // Android's picker is a modal dialog; iOS's is inline. P75's first run
      // found the send button behind it — and the date dialog is followed by a
      // time dialog, each answered with OK.
      await element(by.text('OK')).tap();
      await waitFor(element(by.text('OK')))
        .toBeVisible()
        .withTimeout(TIMEOUT);
      await element(by.text('OK')).tap();
    }
    // The send button sits below the fold once the form opens (P75's first run
    // found it under 75% visible, which Espresso will not tap).
    await waitFor(element(by.id('counter-send')))
      .toBeVisible()
      .whileElement(by.id('invitation-screen'))
      .scroll(250, 'down');
    await element(by.id('counter-send')).tap();

    await waitFor(element(by.id('invitation-answered')))
      .toBeVisible()
      .withTimeout(TIMEOUT);
  });

  itWhenReady('refuses the same link a second time — it is single-use', async () => {
    await device.launchApp({
      newInstance: true,
      url: `https://jeiger.com/i/${sent.eventId}?t=${sent.token}`,
    });

    await waitFor(element(by.id('invitation-used')))
      .toBeVisible()
      .withTimeout(TIMEOUT);
  });

  itWhenReady('lets the organizer approve the round from the responses console', async () => {
    const roundId = await pendingRoundId(sent.participantId);
    if (roundId === null) throw new Error('The counter-proposal opened no round.');

    await device.launchApp({ delete: true, newInstance: true });

    await waitFor(element(by.id('login-screen')))
      .toBeVisible()
      .withTimeout(TIMEOUT);
    await element(by.id('login-email')).typeText(organizer.email);
    await element(by.id('login-password')).typeText(organizer.password);
    await element(by.id('login-submit')).tap();

    await waitFor(element(by.id('home-screen')))
      .toBeVisible()
      .withTimeout(TIMEOUT);

    // Through the app, because `CS-6` is about this screen.
    await device.openURL({ url: `jeiger://events/${sent.eventId}/responses` });

    await waitFor(element(by.id(`participant-${sent.participantId}`)))
      .toBeVisible()
      .withTimeout(TIMEOUT);
    await detoxExpect(element(by.id(`round-${roundId}`))).toBeVisible();

    await element(by.id(`approve-${roundId}`)).tap();

    // The console re-reads after the decision: the round is no longer pending,
    // so its Approve button is gone.
    await waitFor(element(by.id(`approve-${roundId}`)))
      .not.toBeVisible()
      .withTimeout(TIMEOUT);
  });
});
