/**
 * TASK-105c: **Bee and the experiment arms on the web** (`DATE-7`, `FLAG-1`;
 * feature map §15, §37 row 3; ADR-160, ADR-161).
 *
 * Three daters in London, each in their own browser context whose requests
 * carry the edge's `cf-ipcountry: GB` (the country `bee_pilot`'s targeting is
 * asked of). Alice and Ben are on the pilot's invite list; Cara is not.
 *
 * 1. **Bee.** `bee_pilot` in `beta` (invite list + GB) and a running
 *    `bee_pilot` experiment weighted all to `bee`, with two live questions.
 *    Cara sees no invitation on People and is told the pilot is not open to
 *    her — and is in no arm (no exposure row). Ben sees the invitation; his
 *    exposure is stored as `bee`. Ben answers first, so his day's draw finds
 *    nobody complete; Alice answers, and her draw proposes Ben (never Cara).
 *    Alice accepts and waits; Ben sees the same proposal and accepts — the
 *    match is stored with `origin = 'bee'` and is on Ben's Matches.
 * 2. **The arms.** `liked_you_layout` weighted all to `list` and
 *    `suggest_a_date` all to `hidden`. Cara likes Alice; Alice's Liked You is
 *    laid out as a list and her exposure is stored as `list` — and Ben, whom
 *    nobody liked, sees an empty page and is **not** counted. Alice's match
 *    with Ben offers no Suggest a Date and her exposure is `hidden`; once the
 *    experiment concludes, the button is back (the status quo).
 *
 * Every screen passes axe (`color-contrast` aside, tracked in `a11y.spec.ts`).
 * Needs api-core and its stores; skips with the commands otherwise.
 */

/* oxlint-disable no-await-in-loop -- the deck and the exposure rows are
   eventually consistent; the spec polls for them, one read at a time. */

import { AxeBuilder } from '@axe-core/playwright';
import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';

import { API_REQUIRED, apiIsUp, freshAccount, registerThroughForm } from './support/api';
import {
  allowDating,
  cleanUpAccounts,
  cleanUpBee,
  cleanUpDaters,
  concludeExperiment,
  DATABASE_REQUIRED,
  databaseIsLocal,
  enableFlagUntargeted,
  exposureOf,
  flagRowOf,
  inviteToBeePilot,
  matchOriginBetween,
  otherLiveBeeQuestions,
  plantBeeQuestions,
  removeExperiments,
  restoreDatingRules,
  restoreFlagRow,
  seedDaters,
  startExperiment,
  userIdByDisplayName,
  type FlagRow,
} from './support/fixtures';

const PREFIX = 'p105cbee';
/** Experiments and questions this run owns: keys are lower-case, so not `PREFIX`. */
const KEYS = 'p105c_';
const EDGE = { 'cf-ipcountry': 'GB' } as const;
const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'];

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
  const context = await browser.newContext({ extraHTTPHeaders: EDGE });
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

async function axe(page: Page, label: string): Promise<void> {
  const { violations } = await new AxeBuilder({ page })
    .withTags(TAGS)
    .disableRules(['color-contrast'])
    .analyze();
  expect(
    violations,
    `${label}: ${JSON.stringify(violations.map((v) => [v.id, v.nodes.length]))}`,
  ).toEqual([]);
}

/** The arm stored for this person, once the browser's beacon (or the API's read) wrote it. */
async function expectExposure(key: string, person: Person, variant: string): Promise<void> {
  await expect.poll(async () => exposureOf(key, person.userId), { timeout: 15_000 }).toBe(variant);
}

/**
 * Open the deck until `other` is the card on top, passing on anybody else
 * there (Ben, or a dater another run left in London) — the deck shows one
 * person at a time, and the index rebuild is eventually consistent.
 */
async function findInDeck(page: Page, other: Person): Promise<void> {
  const deadline = Date.now() + 60_000;
  for (;;) {
    await page.goto('/dating');
    const top = shown(page, 'person-card');
    if ((await top.filter({ has: page.getByText(other.displayName) }).count()) > 0) return;
    if (Date.now() > deadline) throw new Error(`${other.displayName} never reached the deck.`);
    if ((await top.count()) > 0) {
      await top.getByRole('button', { name: /^Pass / }).click();
      await expect(shown(page, 'dating-outcome')).toContainText('You passed on');
    } else {
      await page.waitForTimeout(2_000);
    }
  }
}

/** Answer the run's two questions on `/dating/bee` and save. */
async function answerBee(page: Page): Promise<void> {
  await page.goto('/dating/bee');
  await expect(shown(page, 'bee-how')).toBeVisible();
  const form = shown(page, 'bee-questionnaire');
  await form
    .getByRole('group', { name: /An ideal Saturday/u })
    .getByRole('radio', { name: 'A long hike' })
    .check();
  await form
    .getByRole('group', { name: /How much do you like the outdoors/u })
    .getByRole('radio', { name: '4' })
    .check();
  await form.getByRole('button', { name: 'Save answers' }).click();
  await expect(shown(page, 'bee-complete')).toHaveAttribute('data-complete', 'true', {
    timeout: 15_000,
  });
}

/** The proposal card naming `other`. */
function proposalWith(page: Page, other: Person) {
  return shown(page, 'bee-proposal').filter({ has: page.getByText(other.displayName) });
}

test.describe.serial('Bee and the experiment arms (TASK-105c)', () => {
  test.setTimeout(240_000);

  let alice: Person;
  let ben: Person;
  let cara: Person;
  const flags = new Map<string, FlagRow>();

  test.beforeAll(async () => {
    test.skip(!(await apiIsUp()), API_REQUIRED);
    test.skip(!(await databaseIsLocal()), DATABASE_REQUIRED);
    const others = await otherLiveBeeQuestions(KEYS);
    test.skip(
      others.length > 0,
      `This database has live Bee questions the spec cannot answer: ${others.join(', ')}.`,
    );
  });

  test.afterAll(async () => {
    for (const [key, row] of flags) await restoreFlagRow(key, row);
    await removeExperiments(KEYS);
    await cleanUpBee(
      KEYS,
      [alice, ben, cara].flatMap((person) => (person === undefined ? [] : [person.userId])),
    );
    await restoreDatingRules();
    await cleanUpAccounts(PREFIX);
    await cleanUpDaters(PREFIX);
    for (const person of [alice, ben, cara]) await person?.context.close();
  });

  test('the invited cohort answers Bee, is proposed to each other and matches', async ({
    browser,
  }) => {
    alice = await signUp(browser, 'Alice');
    ben = await signUp(browser, 'Ben');
    cara = await signUp(browser, 'Cara');
    await seedDaters(PREFIX, [
      { userId: alice.userId, gender: 'woman' },
      { userId: ben.userId, gender: 'man' },
      { userId: cara.userId, gender: 'woman' },
    ]);
    await allowDating();

    for (const key of ['bee_pilot', 'liked_you']) flags.set(key, await flagRowOf(key));
    await inviteToBeePilot([alice.userId, ben.userId], ['GB']);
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

    // Not invited: no invitation, no questions — and in no arm at all.
    await cara.page.goto('/dating');
    await expect(shown(cara.page, 'bee-invite')).toHaveCount(0);
    await cara.page.goto('/dating/bee');
    await expect(shown(cara.page, 'bee-not-offered')).toContainText('invite-only pilot');
    // In the page, not the header: the account menu is a `<details>`, whose role is `group` too.
    await expect(cara.page.getByRole('main').getByRole('group')).toHaveCount(0);
    expect(await exposureOf(`${KEYS}bee`, cara.userId)).toBeNull();

    // Invited: the invitation on People, and the read that drew it counted Ben in `bee`.
    await ben.page.goto('/dating');
    const invite = shown(ben.page, 'bee-invite');
    await expect(invite).toContainText("You're invited to try Bee");
    await axe(ben.page, 'People with the Bee invitation');
    await expectExposure(`${KEYS}bee`, ben, 'bee');
    await invite.getByRole('link', { name: "Answer Bee's questions" }).click();
    await expect(shown(ben.page, 'bee-missing')).toContainText('2 required questions');
    await axe(ben.page, 'Bee onboarding and questionnaire');

    // Ben first: complete, but nobody else is yet, so his day's draw is empty.
    await answerBee(ben.page);
    await expect(shown(ben.page, 'bee-no-proposals')).toBeVisible();

    // Alice second: her draw proposes Ben — and never Cara, who is not in the pilot.
    await answerBee(alice.page);
    const toBen = proposalWith(alice.page, ben);
    await expect(toBen).toBeVisible({ timeout: 15_000 });
    await expect(proposalWith(alice.page, cara)).toHaveCount(0);
    await expect(toBen.getByTestId('bee-why')).toHaveText(
      'Proposed because your answers are alike.',
    );
    await axe(alice.page, 'Bee proposals');
    await toBen.getByRole('button', { name: `Accept ${ben.displayName}` }).click();
    await expect(shown(alice.page, 'dating-outcome')).toContainText(
      `You accepted ${ben.displayName}.`,
    );
    await expect(proposalWith(alice.page, ben).getByTestId('bee-proposal-step')).toHaveAttribute(
      'data-step',
      'waiting',
    );

    // Ben sees the same proposal, and his accept is the match.
    await ben.page.goto('/dating/bee');
    const toAlice = proposalWith(ben.page, alice);
    await toAlice.getByRole('button', { name: `Accept ${alice.displayName}` }).click();
    await expect(shown(ben.page, 'dating-outcome')).toContainText(
      `It's a match with ${alice.displayName}!`,
    );
    await expect(proposalWith(ben.page, alice).getByTestId('bee-proposal-step')).toHaveAttribute(
      'data-step',
      'matched',
    );
    expect(await matchOriginBetween(alice.userId, ben.userId)).toBe('bee');
    await ben.page.goto('/dating/matches');
    await expect(
      shown(ben.page, 'match-card').filter({ has: ben.page.getByText(alice.displayName) }),
    ).toBeVisible();
  });

  test('Liked You is laid out by its arm, Suggest a Date is held back by its arm', async () => {
    await enableFlagUntargeted('liked_you');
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

    // Cara likes Alice from the deck.
    await findInDeck(cara.page, alice);
    await cara.page.getByRole('button', { name: `Like ${alice.displayName}` }).click();
    await expect(shown(cara.page, 'dating-outcome')).toContainText(
      `You liked ${alice.displayName}.`,
    );

    // Alice's Liked You is a list, and that is what she is counted as shown.
    await alice.page.goto('/dating/liked-you');
    await expect(shown(alice.page, 'liked-you-list')).toHaveAttribute('data-layout', 'list');
    await expectExposure(`${KEYS}layout`, alice, 'list');
    await axe(alice.page, 'Liked You as a list');

    // Nobody liked Ben: an empty page shows no layout, so he is not counted.
    await ben.page.goto('/dating/liked-you');
    await expect(shown(ben.page, 'liked-you-list')).toHaveCount(0);
    await ben.page.waitForTimeout(3_000);
    expect(await exposureOf(`${KEYS}layout`, ben.userId)).toBeNull();

    // The match from Bee: Suggest a Date held back, and Alice counted in `hidden`.
    await alice.page.goto('/dating/matches');
    const card = shown(alice.page, 'match-card').filter({
      has: alice.page.getByText(ben.displayName),
    });
    await expect(card).toBeVisible();
    await expect(card.getByRole('button', { name: 'Suggest a Date' })).toHaveCount(0);
    await expectExposure(`${KEYS}suggest`, alice, 'hidden');
    await axe(alice.page, 'Matches with Suggest a Date held back');

    // Concluded, everybody sees the status quo again.
    await concludeExperiment(`${KEYS}suggest`);
    await alice.page.reload();
    await expect(
      shown(alice.page, 'match-card')
        .filter({ has: alice.page.getByText(ben.displayName) })
        .getByRole('button', { name: 'Suggest a Date' }),
    ).toBeVisible();
  });
});
