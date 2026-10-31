/**
 * PRD §7.1 on the phone — **a simulated challenge push opens Play, joins the
 * room and commits a pick** (`P63 · TASK-063`; `RPS-2`, `RPS-3`, `RPS-6`;
 * PDD §9.2, §9.3, §12, §18).
 *
 * ## What this proves that a unit test cannot
 *
 * The Play link is the one part of the game where the *operating system* is
 * in the path: a push arrives with `data.deepLink` (`push.processor.ts`), the
 * tap hands it to the app — cold or running — and the router has to open
 * `/play/:gameId`, join the Colyseus room with a token the API minted, and
 * take a pick that is sealed on the device and posted to the API. None of
 * that is reachable by calling a function; `test/play-arena.test.tsx` covers
 * the arena's decisions against a fake room, and this covers the parts that
 * only exist once a phone is running the app.
 *
 * ## API-assisted, because the challenge cannot be sent from the app yet
 *
 * `e2e/support/fixtures.ts` builds the organizer, the invitee's account, the
 * Date Event under the RPS Challenge, the link, and the acceptance — all
 * through the API, so every `can()` decision and lock on the way is the real
 * one — and then polls for the game `RpsChallengeListener` creates (q341,
 * q349). The consumer form cannot address a challenge to an account (PRD §12
 * q348), so the participant is linked to the invitee's account by SQL, the
 * same stand-in `apps/web/e2e/play.spec.ts` makes.
 *
 * ## The push is simulated where the platform allows it
 *
 * Detox can hand an iOS simulator a notification at launch
 * (`launchApp({ userNotification })`), with the `deepLink` under the
 * payload's custom keys exactly as the API's push processor sends it. Android
 * has no equivalent in Detox, so there the tap is stood in for by the URL the
 * tap resolves to (`device.openURL`) — the same path the handler routes, one
 * step later. Both land on the same screen and the same assertions.
 *
 * ## Status: executed (P75)

Run on the `jeiger_detox` Android emulator at the Phase 3 gate, 4/4. The run
found two room-server defects (a phone's own `Origin` refused, a refused
session's drop corrupting the holder's seat) and that the 3D arena cannot load
on the emulator (PRD §12 q441), so the fixture asks `rps.render_mode = '2d'`.
iOS still needs macOS.

## (Historical) written, not executed
 *
 * As with every Detox suite here (`.detoxrc.cjs`): the Android instrumentation
 * runner needs a config plugin that is still published for `expo@^53`, and no
 * simulator or emulator is available in this environment. PRD §12 carries the
 * gap; this spec is what a run will execute.
 */

import { by, device, element, expect as detoxExpect, waitFor } from 'detox';

import {
  acceptByLink,
  allowDateEventWithoutMatch,
  allowEventCreation,
  cleanUpEvent,
  cleanUpGame,
  cycleWhere,
  eventProgress,
  freshOrganizer,
  gameIdByEvent,
  disableFlag,
  enableFlag,
  openCycle,
  plantBanter,
  preferTwoDimensionalArena,
  restoreDateEventMatchRule,
  restoreRenderMode,
  RoomOpponent,
  sentRpsChallenge,
  stackIsReady,
  STACK_REQUIRED,
  type Organizer,
  type SentEvent,
} from './support/fixtures';

/** Long enough for a cold start plus a room join on a slow emulator. */
const TIMEOUT = 30_000;

/** P84f: the trash-talk bot's line, planted on a resolved cycle. */
const BANTER = 'Paper again? Brave.';

const INVITEE = 'Riley';

describe('PRD §7.1 on the phone — push → Play → commit (P63)', () => {
  let organizer: Organizer;
  let invitee: Organizer;
  let sent: SentEvent;
  let gameId: string;
  let ready = false;

  beforeAll(async () => {
    ready = await stackIsReady();
    if (!ready) return;
    organizer = await freshOrganizer('detox-rps-organizer');
    await allowEventCreation(organizer, { dateMode: true });
    // `date_event.require_match` refuses every Date Event invitee until P67
    // registers the check (PRD §12 q346); the web spec turns it off the same way.
    await allowDateEventWithoutMatch();
    await preferTwoDimensionalArena();
    invitee = await freshOrganizer('detox-rps-invitee');
    sent = await sentRpsChallenge(organizer, INVITEE, invitee.userId);
    // The invitee accepts by the mailed link; `RpsChallengeListener` creates
    // the game and opens cycle 1 (q341). The bus can redeliver once locally.
    await acceptByLink(sent);
    gameId = await gameIdByEvent(sent.eventId);
  });

  afterAll(async () => {
    if (!ready) return;
    await cleanUpGame(sent.eventId);
    await cleanUpEvent(sent.eventId);
    await restoreDateEventMatchRule();
    await restoreRenderMode();
    // `rps_trash_talk` ships off, and a flag left on is a feature the next
    // run's "with it off nothing reaches the screen" assertion would meet.
    await disableFlag('rps_trash_talk');
  });

  const itWhenReady = (name: string, body: () => Promise<void>): void => {
    it(name, async () => {
      if (!ready) {
        console.warn(`Skipped: ${name}\n${STACK_REQUIRED}`);
        return;
      }
      await body();
    });
  };

  itWhenReady(
    'a simulated challenge push opens Play, joins the room and commits a pick',
    async () => {
      /* --- The invitee signs in on a fresh install ----------------------------- */
      await device.launchApp({
        delete: true,
        newInstance: true,
        permissions: { notifications: 'YES' },
      });
      await waitFor(element(by.id('login-screen')))
        .toBeVisible()
        .withTimeout(TIMEOUT);
      await element(by.id('login-email')).typeText(invitee.email);
      await element(by.id('login-password')).typeText(invitee.password);
      await element(by.id('login-submit')).tap();
      await waitFor(element(by.id('home-screen')))
        .toBeVisible()
        .withTimeout(TIMEOUT);

      /* --- The push: `new.rps_accepted` carries the Play link (P60) ----------- */
      const deepLink = `jeiger://play/${gameId}`;
      if (device.getPlatform() === 'ios') {
        // The shape `push.processor.ts` sends: the link under `data.deepLink`,
        // which iOS delivers as the notification's custom `userInfo` keys.
        await device.launchApp({
          newInstance: true,
          userNotification: {
            trigger: { type: 'push' },
            title: 'Riley accepted your challenge',
            body: 'Cycle 1 is open. Pick within 30 minutes.',
            payload: { deepLink },
          },
        });
      } else {
        // Android: Detox cannot hand the app a notification, so the tap is stood
        // in for by the URL the tap resolves to — `pathFromNotification` turns
        // `data.deepLink` into exactly this open.
        await device.openURL({ url: deepLink });
      }

      /* --- Play: the room is joined with the token the API minted ------------- */
      await waitFor(element(by.id('play-screen')))
        .toBeVisible()
        .withTimeout(TIMEOUT);
      await waitFor(element(by.id('rps-room-connected')))
        .toExist()
        .withTimeout(TIMEOUT);
      // Whatever is drawn behind them, the controls are the shared panel.
      await detoxExpect(element(by.id('rps-tile-rock'))).toBeVisible();

      /* --- A pick: sealed on the device, the hash on the API (RPS-6) ----------- */
      await element(by.id('rps-tile-rock')).tap();
      await element(by.id('rps-commit')).tap();
      await waitFor(element(by.text('Committed')))
        .toBeVisible()
        .withTimeout(TIMEOUT);
    },
  );

  itWhenReady(
    'the API holds the hash and only the hash — the pick stayed on the phone',
    async () => {
      const cycle = await openCycle(gameId);
      if (cycle === null) throw new Error('No open cycle on the game.');
      // The invitee is the challengee (p2). A 64-hex commit, no reveal yet.
      if (!/^[0-9a-f]{64}$/u.test(cycle.p2Commit ?? '')) {
        throw new Error(`Expected a sha256 commit for p2, got ${String(cycle.p2Commit)}`);
      }
      if (cycle.p2Reveal !== null) throw new Error('The reveal must wait for both seals.');
    },
  );

  itWhenReady(
    'a cold start on the Play link finds the seal in the keychain and reclaims its held seat',
    async () => {
      await device.launchApp({ newInstance: true, url: `https://jeiger.com/play/${gameId}` });
      await waitFor(element(by.id('play-screen')))
        .toBeVisible()
        .withTimeout(TIMEOUT);
      await waitFor(element(by.text('Committed')))
        .toBeVisible()
        .withTimeout(TIMEOUT);
      /*
       * PRD §12 q458 (P94j): the room holds the killed process's seat for its
       * reconnection window and refuses a *new* session for it, so until P94j a
       * relaunched phone showed "unavailable" here for up to five minutes. The
       * phone now keeps the seat's reconnection token in the keychain and
       * reconnects with it — connected within seconds, not after the window.
       */
      await waitFor(element(by.id('rps-room-connected')))
        .toExist()
        .withTimeout(20_000);
    },
  );

  /*
   * P75 · PDD §18 E2E "… → RPS → **confirmed**" on the phone. The organizer's
   * seat is played from Node (`RoomOpponent`: API move, then a room nudge —
   * ADR-067), and the phone plays the invitee's hand exactly as a person does:
   * the seal from the keychain, the reveal when the room asks, the next pick by
   * a tap. Rock beats scissors twice, so the organizer wins.
   *
   * TASK-211b · `RPS-5` (PRD §12 q1338): a decided match confirms nothing on
   * its own any more — the loser is asked whether they will pay. So the phone
   * plays scissors and loses, opens the event from the result sheet, and
   * answers Yes in its pop-up; only then is the Date Event Confirmed.
   */
  itWhenReady(
    'the organizer answers through the API; the phone loses the match, answers Yes in its pop-up, and the event is Confirmed',
    async () => {
      /*
       * A challenge of its own. The cold start above leaves the first game's
       * seat held for the killed process's reconnection (300 s), and a new
       * session is refused a held seat by design (P59; PRD §12 q458) — which
       * is a question about relaunching, not about §7.1.
       */
      const second = await sentRpsChallenge(organizer, 'Sam', invitee.userId);
      await acceptByLink(second);
      const matchId = await gameIdByEvent(second.eventId);
      await device.openURL({ url: `jeiger://play/${matchId}` });
      await waitFor(element(by.id('rps-room-connected')))
        .toExist()
        .withTimeout(TIMEOUT);

      const opponent = new RoomOpponent(organizer, matchId);
      await opponent.join();
      try {
        /* --- Cycle 1: the phone seals scissors; the organizer seals rock ------ */
        await element(by.id('rps-tile-scissors')).tap();
        await element(by.id('rps-commit')).tap();
        await opponent.commit('rock', 1);
        await cycleWhere(
          matchId,
          (c) => c.cycleNo === 1 && c.p1Commit !== null && c.p2Commit !== null,
        );
        await opponent.reveal(1);
        await waitFor(element(by.id('rps-result-sheet')))
          .toBeVisible()
          .withTimeout(TIMEOUT);

        /* --- P84f · the trash-talk line arrives *after* its cycle (AI-1) ------ */
        /*
         * Planted, not generated: this repository has no vendor credential, so
         * `RpsBanterService` would answer `unavailable`. What the arena owes is
         * the read — that a line stored against a cycle reaches the player
         * watching it, attributed as the commentator's rather than as the
         * opponent's (PRD §12 q340).
         *
         * The timing is the point and is the real one. A line may only exist on
         * a **resolved** cycle (`rps_cycles_banter_resolved_check`), and the job
         * that writes it runs after the decision commits — so the
         * `cycle_resolved` message that opened this sheet went out before there
         * was one. The room learns it on its next read and fills it into the
         * cycle that has none, and the contracts' `toViewState` takes the
         * announced cycle's line from the record when the announcement carried
         * none. The organizer's cycle-2 commit is what makes the room re-read:
         * a move is a nudge (ADR-067).
         */
        await enableFlag('rps_trash_talk');
        if ((await plantBanter(matchId, 1, BANTER)) !== 1) {
          throw new Error('No resolved cycle 1 to plant a line on.');
        }
        await cycleWhere(matchId, (c) => c.cycleNo === 2);
        await opponent.commit('rock', 2);
        await waitFor(element(by.id('rps-banter')))
          .toBeVisible()
          .withTimeout(TIMEOUT);
        /*
         * The whole sentence as a person reads it, label and all.
         *
         * Two things about that string are only true on a device. React Native
         * flattens nested `<Text>` runs into **one** native view, so
         * `by.text(BANTER)` matches nothing at all; and `theme.type.label`
         * carries `textTransform: 'uppercase'`, which Android applies to the
         * text itself — so the word on screen is `COMMENTARY`, while the
         * `@jeiger/ui-native` unit test (jsdom, which applies no transform)
         * sees `commentary`. Both are the same component; only the device
         * knows what it says.
         *
         * Asserting the attribution rather than the line is the point: a line
         * reaching a seat **unattributed** would be the chat channel PRD §12
         * q340 exists to prevent.
         */
        await detoxExpect(element(by.text(`COMMENTARY ${BANTER}`))).toBeVisible();

        await element(by.id('rps-next-cycle')).tap();

        /* --- Cycle 2 ----------------------------------------------------------- */
        await waitFor(element(by.id('rps-tile-scissors')))
          .toBeVisible()
          .withTimeout(TIMEOUT);
        await element(by.id('rps-tile-scissors')).tap();
        await element(by.id('rps-commit')).tap();
        await cycleWhere(
          matchId,
          (c) => c.cycleNo === 2 && c.p1Commit !== null && c.p2Commit !== null,
        );
        await opponent.reveal(2);

        /* --- The match is decided; nothing is confirmed until the loser's Yes --- */
        await waitFor(element(by.id('rps-sheet-open-event')))
          .toBeVisible()
          .withTimeout(TIMEOUT);
        const decided = await eventProgress(second.eventId);
        if (decided.state === 'Confirmed') {
          throw new Error('The Date Event was Confirmed before the loser answered (RPS-5).');
        }

        /* --- TASK-211b: the event screen asks the loser; Yes confirms (§7.1 step 6) */
        await element(by.id('rps-sheet-open-event')).tap();
        await waitFor(element(by.id('rps-pay-yes')))
          .toBeVisible()
          .withTimeout(TIMEOUT);
        await detoxExpect(element(by.id('rps-pay-cancel'))).toBeVisible();
        await element(by.id('rps-pay-yes')).tap();

        const deadline = Date.now() + TIMEOUT;
        let progress = await eventProgress(second.eventId);
        while (progress.state !== 'Confirmed' && Date.now() < deadline) {
          // oxlint-disable-next-line no-await-in-loop -- polling is the point
          await new Promise((resolve) => setTimeout(resolve, 500));
          // oxlint-disable-next-line no-await-in-loop -- polling is the point
          progress = await eventProgress(second.eventId);
        }
        if (progress.state !== 'Confirmed') {
          throw new Error(`Expected the Date Event Confirmed, got ${progress.state}`);
        }
      } finally {
        await opponent.leave();
        await cleanUpGame(second.eventId);
        await cleanUpEvent(second.eventId);
      }
    },
  );
});
