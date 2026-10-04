/**
 * TASK-105e: **Bee and the experiment arms on the phone** (`DATE-7`, `FLAG-1`;
 * the web twin is `apps/web/e2e/bee.spec.ts`, P105c).
 *
 * Three daters in London. Alice and Ben are on `bee_pilot`'s invite list (no
 * country restriction: the phone carries no edge country header); Cara is
 * not. Alice and Cara are the other phones — their acts go through the routes
 * their screens call. Ben drives the device:
 *
 * 1. **Bee.** A running `bee_pilot` experiment weighted all to `bee`, two live
 *    questions, and Alice has answered both. Ben opens People and sees the
 *    invitation — and the read that drew it stored his exposure as `bee`. He
 *    answers on the phone; the re-read draws his day's set, which proposes
 *    Alice. Alice accepts; Ben's Accept is the match, stored with
 *    `origin = 'bee'`.
 * 2. **The arms.** `suggest_a_date` weighted all to `hidden` and
 *    `liked_you_layout` all to `list`. The Bee match on Ben's Matches offers no
 *    Suggest a Date and his exposure is `hidden`; Cara liked Ben, so his Liked
 *    You lays her out as a list and his exposure is `list`.
 *
 * What the device adds to the Jest suite: the new screens mount on Hermes (an
 * import that throws is a crash of every route), the native radios are driven
 * by their accessibility labels, and every exposure and the match land in the
 * tables. Run it the way `.claude/rules/mobile.md` records (the embedded-bundle
 * debug APK, `android.attached.debug`); without the stack every case skips.
 */

/* oxlint-disable no-await-in-loop -- the proposal is drawn by the device's own
   read; the fixture polls for it, one read at a time. */

import assert from 'node:assert/strict';
import { by, device, element, expect as detoxExpect, waitFor } from 'detox';

import {
  acceptBeeProposalThroughApi,
  allowDating,
  answerBeeThroughApi,
  awaitExposure,
  cleanUpBee,
  cleanUpDaters,
  enableFlagUntargeted,
  flagRowOf,
  freshDater,
  grantAndroidPermissions,
  inviteToBeePilot,
  likeThroughApi,
  matchOrigins,
  otherLiveBeeQuestions,
  plantBeeQuestions,
  removeExperiments,
  restoreDatingRules,
  restoreFlagRow,
  seedDaters,
  stackIsReady,
  startExperiment,
  STACK_REQUIRED,
  type FlagRow,
  type Organizer,
} from './support/fixtures';

const PREFIX = 'p105ebee';
/** Experiments and questions this run owns. */
const KEYS = 'p105e_';
const TIMEOUT = 30_000;

/** Alice accepts once Ben's own read has drawn the proposal naming her. */
async function aliceAccepts(alice: Organizer, ben: Organizer): Promise<void> {
  const deadline = Date.now() + 30_000;
  for (;;) {
    try {
      await acceptBeeProposalThroughApi(alice, ben.userId);
      return;
    } catch (caught) {
      if (Date.now() > deadline) throw caught;
      await new Promise((resolve) => setTimeout(resolve, 1_000));
    }
  }
}

describe('TASK-105e on the phone — Bee and the experiment arms', () => {
  let alice: Organizer;
  let ben: Organizer;
  let cara: Organizer;
  let ready = false;
  const flags = new Map<string, FlagRow>();

  beforeAll(async () => {
    ready = await stackIsReady();
    if (!ready) return;
    const others = await otherLiveBeeQuestions(KEYS);
    if (others.length > 0) {
      ready = false;
      console.warn(
        `This database has live Bee questions the spec cannot answer: ${others.join(', ')}.`,
      );
      return;
    }

    alice = await freshDater(PREFIX, 'Alice');
    ben = await freshDater(PREFIX, 'Ben');
    cara = await freshDater(PREFIX, 'Cara');
    await seedDaters(PREFIX, [
      { userId: alice.userId, gender: 'woman' },
      { userId: ben.userId, gender: 'man' },
      { userId: cara.userId, gender: 'woman' },
    ]);
    await allowDating();

    for (const key of ['bee_pilot', 'liked_you']) flags.set(key, await flagRowOf(key));
    await inviteToBeePilot([alice.userId, ben.userId]);
    await enableFlagUntargeted('liked_you');
    await startExperiment({
      key: `${KEYS}bee`,
      surface: 'bee_pilot',
      flagKey: 'bee_pilot',
      variants: [
        { key: 'swipe', weightBps: 0 },
        { key: 'bee', weightBps: 10_000 },
      ],
      goal: 'match.created',
    });
    await startExperiment({
      key: `${KEYS}layout`,
      surface: 'liked_you_layout',
      flagKey: 'liked_you',
      variants: [
        { key: 'grid', weightBps: 0 },
        { key: 'list', weightBps: 10_000 },
      ],
      goal: 'match.created',
    });
    await startExperiment({
      key: `${KEYS}suggest`,
      surface: 'suggest_a_date',
      flagKey: 'suggest_a_date',
      variants: [
        { key: 'shown', weightBps: 0 },
        { key: 'hidden', weightBps: 10_000 },
      ],
      goal: 'event.sent',
    });
    await plantBeeQuestions([
      {
        key: `${KEYS}weekend`,
        kind: 'single',
        prompt: 'An ideal Saturday?',
        options: [
          { key: 'hike', label: 'A long hike' },
          { key: 'film', label: 'A film and dinner' },
        ],
        required: true,
      },
      {
        key: `${KEYS}outdoors`,
        kind: 'scale',
        prompt: 'How much do you like the outdoors?',
        options: [],
        required: true,
      },
    ]);

    // The other phones: Alice has answered Bee, Cara (not in the pilot) liked Ben.
    await answerBeeThroughApi(alice, [
      { questionKey: `${KEYS}weekend`, value: ['hike'] },
      { questionKey: `${KEYS}outdoors`, value: 4 },
    ]);
    await likeThroughApi(cara, ben.userId);
  });

  afterAll(async () => {
    if (!ready) return;
    for (const [key, row] of flags) await restoreFlagRow(key, row);
    await removeExperiments(KEYS);
    await cleanUpBee(KEYS, [alice.userId, ben.userId, cara.userId]);
    await restoreDatingRules();
    await cleanUpDaters(PREFIX);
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

  itWhenReady('Ben is invited on People, answers Bee and matches Alice', async () => {
    await device.launchApp({
      newInstance: true,
      permissions: { notifications: 'YES', location: 'inuse' },
    });
    if (device.getPlatform() === 'android') {
      await device.terminateApp();
      grantAndroidPermissions(device.id, [
        'android.permission.ACCESS_FINE_LOCATION',
        'android.permission.ACCESS_COARSE_LOCATION',
        'android.permission.POST_NOTIFICATIONS',
      ]);
      await device.launchApp({ newInstance: true });
    }
    await waitFor(element(by.id('login-screen')))
      .toBeVisible()
      .withTimeout(TIMEOUT);
    await element(by.id('login-email')).replaceText(ben.email);
    await element(by.id('login-password')).replaceText(ben.password);
    await element(by.id('login-submit')).tap();
    await waitFor(element(by.id('home-screen')))
      .toBeVisible()
      .withTimeout(TIMEOUT);

    await element(by.id('tab-profile')).tap();
    await waitFor(element(by.id('profile-scroll')))
      .toBeVisible()
      .withTimeout(TIMEOUT);
    await waitFor(element(by.id('link-dating')))
      .toBeVisible()
      .whileElement(by.id('profile-scroll'))
      .scroll(200, 'down');
    await element(by.id('link-dating')).tap();

    // The invitation above the deck — and the read that drew it counted Ben in `bee`.
    await waitFor(element(by.id('bee-invite')))
      .toBeVisible()
      .withTimeout(TIMEOUT);
    await detoxExpect(element(by.text("Answer Bee's questions"))).toBeVisible();
    assert.equal(await awaitExposure(`${KEYS}bee`, ben.userId), 'bee');

    await element(by.id('bee-invite-open')).tap();
    await waitFor(element(by.id('bee-how')))
      .toBeVisible()
      .withTimeout(TIMEOUT);

    // The questionnaire, driven by the controls' accessible names. On Android
    // `by.label` also matches the visible text inside a control, so each
    // matcher asks for the control that contains its own words.
    const hike = element(by.label('A long hike').withDescendant(by.text('A long hike')));
    await waitFor(hike).toBeVisible().whileElement(by.id('dating-bee')).scroll(200, 'down');
    await hike.tap();
    // The scale's point: the only control named "4" on this screen.
    const four = element(by.label('4').withDescendant(by.text('4')));
    // The rest of the questionnaire fits once the screen is at its bottom.
    await element(by.id('dating-bee')).scrollTo('bottom');
    await four.tap();
    await detoxExpect(element(by.id('bee-missing'))).not.toExist();
    await element(by.id('bee-save')).tap();
    await waitFor(element(by.id('bee-complete')))
      .toExist()
      .withTimeout(TIMEOUT);

    // Ben's re-read drew his day's set, which proposes Alice; she accepts.
    await aliceAccepts(alice, ben);
    const accept = element(by.label('Accept Alice').withDescendant(by.text('Accept Alice')));
    await waitFor(accept).toBeVisible().whileElement(by.id('dating-bee')).scroll(300, 'down');
    await accept.tap();

    await waitFor(element(by.id('dating-match-outcome')))
      .toBeVisible()
      .withTimeout(TIMEOUT);
    await detoxExpect(element(by.text("It's a match with Alice!"))).toBeVisible();
    const origins = await matchOrigins(ben.userId);
    assert.deepEqual(
      origins.map((row) => row.origin),
      ['bee'],
    );
  });

  itWhenReady('Matches holds Suggest a Date back and Liked You is a list', async () => {
    await element(by.id('see-matches')).tap();
    await waitFor(element(by.id('match-open-chat')))
      .toBeVisible()
      .withTimeout(TIMEOUT);
    await detoxExpect(element(by.id('match-suggest-date'))).not.toExist();
    assert.equal(await awaitExposure(`${KEYS}suggest`, ben.userId), 'hidden');

    await element(by.id('dating-tab-liked-you')).tap();
    await waitFor(element(by.id('dating-liked-you')))
      .toBeVisible()
      .withTimeout(TIMEOUT);
    // Whichever shape this account's plan answers, it is laid out by the `list` arm.
    let laidOut = false;
    for (const id of ['liked-you-blurred-list', 'liked-you-full-list']) {
      try {
        await waitFor(element(by.id(id)))
          .toExist()
          .withTimeout(5_000);
        laidOut = true;
        break;
      } catch {
        // The other shape.
      }
    }
    assert.ok(laidOut, 'Liked You drew neither shape in the list arm.');
    assert.equal(await awaitExposure(`${KEYS}layout`, ben.userId), 'list');
  });
});
