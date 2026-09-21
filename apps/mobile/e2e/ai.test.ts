/**
 * TASK-084f's acceptance on the phone — **the AI surfaces, on a device**
 * (`AI-1`, `EVT-3`, `PROF-4`, `HOME-5`; the web twin is `apps/web/e2e/ai.spec.ts`,
 * P84e). The RPS banter line is in `play.test.ts`, where there is a match.
 *
 * ## What can be proved here, and what cannot
 *
 * This repository has no vendor credential, so **no model can be asked**.
 * Every feature answers its "nothing to show" branch — which is not a
 * consolation prize: all five prompts ship named and unregistered (PRD §12
 * q586, q592, q593), so the refusal is the state every real deployment starts
 * in and the one a reader will actually meet.
 *
 * So each surface is proved the way it can be, and the thing worth proving is
 * that the **three outcomes stay apart**:
 *
 * - before any grant, `can()` refuses and the panel says so by the *step*;
 * - with the grant, the model cannot be reached and the panel says *that*,
 *   which is a different sentence;
 * - and the two event asks, gated on a quota, say the one thing their 503
 *   deserves — there is no third answer for them to show.
 *
 * ## Running it
 *
 * `pnpm --filter @jeiger/mobile exec detox build -c android.emu.debug`, Metro
 * (`pnpm --filter @jeiger/mobile dev`), api-core on the local stores, then
 * `detox test -c android.emu.debug e2e/ai.test.ts`. Without the stack every
 * case skips with the commands (`STACK_REQUIRED`).
 */

import { by, device, element, expect as detoxExpect, waitFor } from 'detox';

import {
  allowAiGeneration,
  allowEventCreation,
  disableFlag,
  draftEvent,
  enableFlag,
  freshOrganizer,
  grantConsumerCapability,
  revokeAiGeneration,
  revokeConsumerCapability,
  stackIsReady,
  STACK_REQUIRED,
  writeBio,
  type Organizer,
} from './support/fixtures';

const PREFIX = 'p84ai';

/** A cold start plus a first read on a slow emulator. */
const TIMEOUT = 30_000;
/** A model call the API will refuse; the route still has its own timeout. */
const ASK_TIMEOUT = 45_000;

describe('TASK-084f — the AI surfaces on the phone (P84f)', () => {
  let organizer: Organizer;
  let recipient: Organizer;
  let eventId: string;
  let ready = false;

  beforeAll(async () => {
    ready = await stackIsReady();
    if (!ready) return;

    organizer = await freshOrganizer(PREFIX);
    recipient = await freshOrganizer(`${PREFIX}-gift`);
    // A brand-new account has no `profiles` row until its first write, and
    // `/profiles/:userId` is a 404 until there is one.
    await writeBio(recipient, `${PREFIX} collects woodworking tools.`);

    /*
     * A **Date Event**, not a Meetup, and that is a local-database decision
     * rather than a product one (P84e's web spec made the same call): this
     * machine still carries P57's pilot `geo_feature_rules` row for
     * `event.create.meetup`, which makes the key an allow-list and refuses
     * every caller whose country the edge did not supply — and a fixture
     * calling the API from Node supplies none. `event.create.date` is gated by
     * a flag instead, which `allowEventCreation` turns on.
     */
    await allowEventCreation(organizer, { dateMode: true });
    eventId = await draftEvent(organizer, 'date', `${PREFIX} skewers`);

    // Both flags ship off (PDD §19 step 1) and both gate nothing the route
    // could answer without them.
    await enableFlag('ai_event_planner');
    await enableFlag('ai_gift_suggestions');
    await enableFlag('ai_photo_feedback');
    await enableFlag('gift_this');
  });

  afterAll(async () => {
    if (!ready) return;
    /*
     * The grants come off here rather than at the end of the case that made
     * them. A cell left on the consumer default plan is not inert: the next
     * run's "before the grant this is refused" assertion would meet a granted
     * capability, which is how a failed run poisons the one after it (P84e).
     */
    await revokeAiGeneration(organizer.userId);
    await revokeConsumerCapability('photo.insights', organizer.userId);
    await revokeConsumerCapability('gift.send', organizer.userId);
    await disableFlag('ai_event_planner');
    await disableFlag('ai_gift_suggestions');
    await disableFlag('ai_photo_feedback');
    await disableFlag('gift_this');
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

  /**
   * A fresh install and a sign-in.
   *
   * Also how a grant is made visible: `lib/can.ts` keeps **one long-lived
   * entitlement client for the whole app** with a thirty-second memo (there is
   * exactly one viewer on a phone), and `device.openURL` on a running app does
   * not restart the process — so a cell written between two `openURL`s is
   * still answered from the memo. Re-installing is what drops it, and it is
   * also the honest thing to assert: what a person sees after buying a plan is
   * the next launch.
   */
  const signIn = async (who: Organizer): Promise<void> => {
    await device.launchApp({ delete: true, newInstance: true });
    await waitFor(element(by.id('login-screen')))
      .toBeVisible()
      .withTimeout(TIMEOUT);
    await element(by.id('login-email')).replaceText(who.email);
    await element(by.id('login-password')).replaceText(who.password);
    await element(by.id('login-submit')).tap();
    await waitFor(element(by.id('home-screen')))
      .toBeVisible()
      .withTimeout(TIMEOUT);
  };

  itWhenReady(
    'the description button and the planner are drawn only once the quota is sold, and each hands back one sentence',
    async () => {
      await signIn(organizer);

      /* --- Before the grant: neither control exists -------------------------- */
      /*
       * `can('event.ai_generate')` denies at `plan` on a fresh database, and
       * `allow` is what the screen draws on — so the form is simply the form.
       * That is exactly what it should do when a capability is denied.
       */
      await device.openURL({ url: `jeiger://events/${eventId}/edit` });
      await waitFor(element(by.id('edit-event-screen')))
        .toBeVisible()
        .withTimeout(TIMEOUT);
      await detoxExpect(element(by.id('ai-description'))).not.toExist();
      await detoxExpect(element(by.id('ai-planner'))).not.toExist();

      /* --- With the grant ----------------------------------------------------- */
      await allowAiGeneration(organizer.userId);
      await signIn(organizer);
      await device.openURL({ url: `jeiger://events/${eventId}/edit` });
      await waitFor(element(by.id('ai-planner')))
        .toBeVisible()
        .withTimeout(TIMEOUT);

      /* --- `POST /events/ai-generate` ---------------------------------------- */
      await element(by.id('ai-description-prompt')).replaceText('skewers and sake');
      await element(by.id('ai-description-ask')).tap();
      await waitFor(element(by.id('ai-description-error')))
        .toBeVisible()
        .withTimeout(ASK_TIMEOUT);

      /* --- `POST /events/:id/ai-plan` ---------------------------------------- */
      await element(by.id('ai-plan-ask')).tap();
      await waitFor(element(by.id('ai-plan-error')))
        .toBeVisible()
        .withTimeout(ASK_TIMEOUT);
      // No plan, and nothing pretending to be one.
      await detoxExpect(element(by.id('ai-plan'))).not.toExist();
    },
  );

  itWhenReady(
    'profile guidance and photo feedback each say a different thing before and after the grant',
    async () => {
      await signIn(organizer);

      /* --- Before the grant: the whole section is absent ---------------------- */
      await device.openURL({ url: 'jeiger://profile/edit' });
      await waitFor(element(by.id('edit-profile-screen')))
        .toBeVisible()
        .withTimeout(TIMEOUT);
      await detoxExpect(element(by.id('profile-ai-insights'))).not.toExist();

      /* --- With the grant ----------------------------------------------------- */
      await grantConsumerCapability('photo.insights', true, organizer.userId);
      await signIn(organizer);
      await device.openURL({ url: 'jeiger://profile/edit' });
      /*
       * Scrolled to, not merely waited for: the section is at the foot of the
       * catalogue-driven editor, and Detox's `toBeVisible()` means 75 % of the
       * view is on screen — an element below the fold is *not* visible, which
       * reads in a failure exactly like an element that was never rendered.
       */
      await waitFor(element(by.id('profile-guidance-ask')))
        .toBeVisible()
        .whileElement(by.id('profile-form'))
        .scroll(400, 'down');

      await element(by.id('profile-guidance-ask')).tap();
      await waitFor(element(by.id('profile-guidance-unavailable')))
        .toBeVisible()
        .withTimeout(ASK_TIMEOUT);

      /*
       * With no photographs the ask is not offered at all, and the screen says
       * why — a button that could only ever answer "nothing" is worse than one
       * that explains itself, and a vision call is billed per image.
       */
      await waitFor(element(by.id('photo-insights-no-photos')))
        .toBeVisible()
        .whileElement(by.id('profile-form'))
        .scroll(200, 'down');
      await detoxExpect(element(by.id('photo-insights-unavailable'))).not.toExist();
    },
  );

  itWhenReady(
    'gift ideas are a button on somebody else’s profile, worded by the step before the grant',
    async () => {
      await signIn(organizer);

      /* --- Not on your own profile ------------------------------------------- */
      // `viewerRelation === 'self'`: nobody buys themselves a present.
      await device.openURL({ url: `jeiger://u/${organizer.userId}` });
      await waitFor(element(by.id('public-profile-screen')))
        .toBeVisible()
        .withTimeout(TIMEOUT);
      await detoxExpect(element(by.id('gift-ideas-panel'))).not.toExist();

      /* --- Somebody else's: refused at `plan`, and it says so ----------------- */
      await device.openURL({ url: `jeiger://u/${recipient.userId}` });
      await waitFor(element(by.id('gift-ideas-ask')))
        .toBeVisible()
        .withTimeout(TIMEOUT);
      await element(by.id('gift-ideas-ask')).tap();
      await waitFor(element(by.id('gift-ideas-denied')))
        .toBeVisible()
        .withTimeout(ASK_TIMEOUT);
      // Never "no ideas about your friend": that would be a claim about the
      // friend rather than about this account's capabilities.
      await detoxExpect(element(by.id('gift-ideas-unavailable'))).not.toExist();

      /* --- With the grant: a different sentence -------------------------------- */
      /*
       * No re-install needed here, and that is the difference worth noticing:
       * nothing on this screen asks `can()` — the panel is always drawn and the
       * *route* decides. So the grant is visible as soon as the API's own
       * entitlement cache is dropped, which `grantConsumerCapability` does.
       */
      await grantConsumerCapability('gift.send', true, organizer.userId);
      await device.openURL({ url: `jeiger://u/${recipient.userId}` });
      await element(by.id('gift-ideas-ask')).tap();
      await waitFor(element(by.id('gift-ideas-unavailable')))
        .toBeVisible()
        .withTimeout(ASK_TIMEOUT);
      await detoxExpect(element(by.id('gift-ideas-denied'))).not.toExist();
    },
  );
});
