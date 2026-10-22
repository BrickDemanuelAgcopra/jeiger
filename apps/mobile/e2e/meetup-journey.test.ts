/**
 * **PRD §7.2 on a phone** — Product → Meetup Event → counter-proposal loop →
 * Confirmed (`P57 · TASK-057`; `EVT-1`, `EVT-6`, `CS-1`, `CS-3`, `CS-5`,
 * `CS-6`; PDD §8.1, §8.2, §8.3, §18 "E2E").
 *
 * The web sibling of this journey is `apps/web/e2e/meetup-journey.spec.ts`, and
 * the two are deliberately not the same spec twice. The browser one starts at a
 * masonry card and walks the organizer's form, because that is where a person
 * plans an event. This one starts where a **phone** is the natural device: a
 * link arriving in a message, answered by somebody who may have no account, and
 * an organizer deciding on the move.
 *
 * ## What only a device proves
 *
 * The invitee's half is opened by the *operating system* — a universal link
 * handed to the app before any JavaScript of ours runs, on a cold start, with
 * nothing in the keychain. `test/invitation-link.test.ts` covers the parse and
 * the refusal mapping; the parts below exist only once a phone is running the
 * app.
 *
 * ## Where the second participant is
 *
 * §7.2 needs more than one guest — `PartiallyAccepted` is a state that cannot
 * happen with one — and this run has one device. So **Sam answers through the
 * public token route** (`approveByLink`), which is the same HTTP call the
 * screen makes, through the same state machine and the same parent lock; and
 * **Alex is driven through the app**, because the invitation form and the
 * responses console are the screens `CS-5` and `CS-6` are about.
 *
 * ## The rule this journey exists for
 *
 * Approving a **share** is not like approving a time. `reapportionForCounter`
 * moves the rest of the bill over everybody else, and anybody whose share moved
 * goes back to `Invited` with a fresh link — an acceptance of 33% is not an
 * acceptance of 39%. So the event does **not** confirm when the organizer
 * approves Alex; it confirms when Sam accepts the *new* terms.
 *
 * ## Selectors are `testID`s, never copy
 *
 * The one exception is the state badge, and it is not an exception: the
 * expected text is `EVENT_STATE_LABELS` imported from `@jeiger/contracts` —
 * the same table the badge renders from — so a relabelling changes both at
 * once and neither silently.
 *
 * ## Status
 *
 * **Executed:** 1/1 on Android at the Phase 3 gate (P75); the text below is the record of why it had not run.
 *
 * Runs only where Detox can build and boot the app. See the suite record in
 * `docs/tasks/completed/` and the note in `.detoxrc.cjs` for what that needs.
 */

import { by, device, element, expect as detoxExpect, waitFor } from 'detox';
import { EVENT_STATE_LABELS } from '@jeiger/contracts';

import {
  allowEventCreation,
  approveByLink,
  cleanUpEvent,
  eventProgress,
  freshOrganizer,
  pendingRoundId,
  plantInvitationLink,
  sentMeetupEvent,
  stackIsReady,
  STACK_REQUIRED,
  type Organizer,
  type SentMeetup,
} from './support/fixtures';

/** Long enough for a cold start plus a round trip on a slow emulator. */
const TIMEOUT = 30_000;

const SAM = 'Sam';
const ALEX = 'Alex';

/** Alex's share, every round. A step of `costshare.pct_steps`, so it is takeable. */
const ALEX_PCT = 20;

describe('PRD §7.2 — Meetup, two guests, a counter-proposal loop, Confirmed', () => {
  let organizer: Organizer;
  let meetup: SentMeetup;
  let ready = false;

  const idOf = (name: string): string => {
    const found = meetup.participants.find((row) => row.name === name);
    if (found === undefined) throw new Error(`No participant named ${name}`);
    return found.participantId;
  };

  beforeAll(async () => {
    ready = await stackIsReady();
    if (!ready) return;
    organizer = await freshOrganizer('detox-meetup');
    // A Meetup needs no flag — its kind has none — but it does need the plan
    // cell, which is step 4 of the pipeline and refuses without one.
    await allowEventCreation(organizer);
    meetup = await sentMeetupEvent(organizer, [SAM, ALEX]);
  });

  afterAll(async () => {
    if (ready) await cleanUpEvent(meetup.eventId);
  });

  /*
   * A skip rather than a failure when the stack is not up: this suite is about
   * the app, and "the developer has not started Postgres" is not a defect in
   * it. The message says exactly what to start.
   */
  const itWhenReady = (name: string, body: () => Promise<void>): void => {
    it(
      name,
      async () => {
        if (!ready) {
          console.warn(`Skipped: ${name}\n${STACK_REQUIRED}`);
          return;
        }
        await body();
        // The whole of §7.2 in one test — five cold launches on an emulator. The
        // suite's 180 s default is one screen's budget, not a journey's (P75).
      },
      600_000,
    );
  };

  itWhenReady(
    'a participant counter-proposes on a Meetup and the organizer approves it',
    async () => {
      /* --- §7.2 step 3: Sam approves, so the event is partly accepted -------- */
      await approveByLink(meetup.eventId, SAM);
      const afterSam = await eventProgress(meetup.eventId);
      if (afterSam.state !== 'PartiallyAccepted') {
        throw new Error(`One acceptance of two should be PartiallyAccepted, not ${afterSam.state}`);
      }

      /* --- Alex opens the link the OS hands the app, signed out -------------- */
      const first = await plantInvitationLink(meetup.eventId, ALEX);
      await device.launchApp({
        delete: true,
        newInstance: true,
        url: `https://jeiger.com/i/${meetup.eventId}?t=${first.token}`,
        permissions: { notifications: 'YES' },
      });

      await waitFor(element(by.id('invitation-screen')))
        .toBeVisible()
        .withTimeout(TIMEOUT);
      // Read without a session, and reading never spends the link.
      await detoxExpect(element(by.id('invitation-cost-share'))).toBeVisible();
      await detoxExpect(element(by.id('invitation-approve'))).toBeVisible();

      /* --- …and counter-proposes a share, which is the interesting counter --- */
      await element(by.id('invitation-counter')).tap();
      await waitFor(element(by.id('counter-pct')))
        .toBeVisible()
        .withTimeout(TIMEOUT);
      await element(by.id('counter-pct')).tap();
      await element(by.text(`${String(ALEX_PCT)}%`)).tap();
      // Below the fold once the form opens (P75: under 75% visible, no tap).
      await waitFor(element(by.id('counter-send')))
        .toBeVisible()
        .whileElement(by.id('invitation-screen'))
        .scroll(250, 'down');
      await element(by.id('counter-send')).tap();
      await waitFor(element(by.id('invitation-answered')))
        .toBeVisible()
        .withTimeout(TIMEOUT);

      /* --- §7.2 step 4: the organizer rejects round 1 ------------------------ */
      const round1 = await pendingRoundId(idOf(ALEX));
      if (round1 === null) throw new Error('The counter-proposal opened no round.');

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

      await device.openURL({ url: `jeiger://events/${meetup.eventId}/responses` });
      await waitFor(element(by.id(`participant-${idOf(ALEX)}`)))
        .toBeVisible()
        .withTimeout(TIMEOUT);
      // Both guests are on the console, and the event is partly accepted.
      await detoxExpect(element(by.id(`participant-${idOf(SAM)}`))).toBeVisible();
      // By its words: Android flattens the badge's View (no native children),
      // and neither `toHaveText` nor an id on the label Text matched on this
      // Fabric build — `by.text`, which `play.test.ts` relies on, does (P75).
      await detoxExpect(element(by.text(EVENT_STATE_LABELS.PartiallyAccepted))).toBeVisible();

      await element(by.id(`reject-${round1}`)).tap();
      await waitFor(element(by.id(`reject-${round1}`)))
        .not.toBeVisible()
        .withTimeout(TIMEOUT);

      /* --- Alex counters again on the new link (round 2) --------------------- */
      const second = await plantInvitationLink(meetup.eventId, ALEX);
      await device.launchApp({
        delete: true,
        newInstance: true,
        url: `https://jeiger.com/i/${meetup.eventId}?t=${second.token}`,
      });
      await waitFor(element(by.id('invitation-screen')))
        .toBeVisible()
        .withTimeout(TIMEOUT);
      await element(by.id('invitation-counter')).tap();
      await waitFor(element(by.id('counter-pct')))
        .toBeVisible()
        .withTimeout(TIMEOUT);
      await element(by.id('counter-pct')).tap();
      await element(by.text(`${String(ALEX_PCT)}%`)).tap();
      // Below the fold once the form opens (P75: under 75% visible, no tap).
      await waitFor(element(by.id('counter-send')))
        .toBeVisible()
        .whileElement(by.id('invitation-screen'))
        .scroll(250, 'down');
      await element(by.id('counter-send')).tap();
      await waitFor(element(by.id('invitation-answered')))
        .toBeVisible()
        .withTimeout(TIMEOUT);

      /* --- The organizer approves round 2 ------------------------------------ */
      const round2 = await pendingRoundId(idOf(ALEX));
      if (round2 === null) throw new Error('The second counter-proposal opened no round.');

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
      await device.openURL({ url: `jeiger://events/${meetup.eventId}/responses` });
      await waitFor(element(by.id(`approve-${round2}`)))
        .toBeVisible()
        .withTimeout(TIMEOUT);
      await element(by.id(`approve-${round2}`)).tap();
      await waitFor(element(by.id(`approve-${round2}`)))
        .not.toBeVisible()
        .withTimeout(TIMEOUT);

      /*
       * The rule in the header, on the screen: Alex is accepted, Sam's share
       * moved so Sam is invited again, and the event is NOT confirmed.
       */
      const afterApproval = await eventProgress(meetup.eventId);
      if (
        afterApproval.statuses[SAM] !== 'Invited' ||
        afterApproval.statuses[ALEX] !== 'Accepted'
      ) {
        throw new Error(
          `Approving a share should re-invite whoever it moved; got ${JSON.stringify(afterApproval.statuses)}`,
        );
      }
      // By its words: Android flattens the badge's View (no native children),
      // and neither `toHaveText` nor an id on the label Text matched on this
      // Fabric build — `by.text`, which `play.test.ts` relies on, does (P75).
      await detoxExpect(element(by.text(EVENT_STATE_LABELS.PartiallyAccepted))).toBeVisible();

      /* --- §7.2 step 5: Sam accepts the new terms → Confirmed ---------------- */
      await approveByLink(meetup.eventId, SAM);
      // The truth first, then the screen. Opening the URL of the route already
      // on screen does not re-read it (P75), so the console is cold-started.
      const deadline = Date.now() + TIMEOUT;
      let confirmed = await eventProgress(meetup.eventId);
      while (confirmed.state !== 'Confirmed' && Date.now() < deadline) {
        // oxlint-disable-next-line no-await-in-loop -- polling is the point
        await new Promise((resolve) => setTimeout(resolve, 500));
        // oxlint-disable-next-line no-await-in-loop -- polling is the point
        confirmed = await eventProgress(meetup.eventId);
      }
      if (confirmed.state !== 'Confirmed') {
        throw new Error(
          `Sam's acceptance should confirm the event; got ${JSON.stringify(confirmed)}`,
        );
      }
      await device.launchApp({
        newInstance: true,
        url: `jeiger://events/${meetup.eventId}/responses`,
      });
      await waitFor(element(by.text(EVENT_STATE_LABELS.Confirmed)))
        .toBeVisible()
        .withTimeout(TIMEOUT);
    },
  );
});
