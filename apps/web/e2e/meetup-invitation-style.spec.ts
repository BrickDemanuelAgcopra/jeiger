/* oxlint-disable no-await-in-loop -- each loop drives ONE page in sequence. */
/**
 * The Invitation Style of a Meetup Event (TASK-172 · `EVT-15`; PRD §12 q1261,
 * q1272, q1273).
 *
 * The creator makes a Meetup from a card and, on its edit page:
 *
 *  1. picks the Dinner template from the library (narrowed by mood) — the
 *     live preview turns midnight with the candles artwork and white text,
 *     the colour the style **computed**;
 *  2. saves it, and the event page draws the same frame;
 *  3. uploads a real three-frame animated GIF as the poster
 *     (`purpose=poster`, the plan cell granted) — the pipeline keeps it
 *     animated (an `animated` variant), square; saved, the style names it.
 *     It is not drawn until moderation approves it (the API's rule), so the
 *     page keeps the template's artwork meanwhile;
 *  4. without the plan cell, the custom hue and the poster are locked, said
 *     so, and a template is still free.
 *
 * axe on the editor. Fixtures: the listing and venue, `allowEventCreation`,
 * `event.invitation_style.custom` (revoked after), and `invitation_style`
 * restored to what it was.
 */

import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { AxeBuilder } from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

import { pickCreateEvent } from './support/card-menu';
import { API_REQUIRED, apiIsUp, freshAccount, registerThroughForm } from './support/api';
import {
  allowEventCreation,
  cleanUp,
  cleanUpAccounts,
  cleanUpEvents,
  clearConfig,
  clearFeedOrderCache,
  configValue,
  DATABASE_REQUIRED,
  databaseIsLocal,
  enableFlag,
  flagStateOf,
  grantConsumerCapability,
  invitationStyleRow,
  makeVenue,
  mediaVariantNames,
  restoreFlagState,
  revokeConsumerCapability,
  seedListing,
  setConfig,
  userIdByDisplayName,
  type SeededListing,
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

const PREFIX = 'p172style';
const EDGE = { 'cf-ipcountry': 'CA' } as const;
const FLAGS = ['invitation_style'] as const;
const POSTER = join(import.meta.dirname, 'fixtures', 'party-poster.gif');

let listing: SeededListing;
const flagsFound = new Map<string, string>();
/*
 * A long-lived database can hold `upload.allowed_image_mime_types` from before
 * GIF joined its default (P17); a fresh one has it. The spec says what it needs
 * and puts the row back exactly as it found it.
 */
const MIME_KEY = 'upload.allowed_image_mime_types';
let mimeFound: unknown;

async function createMeetupFromCard(page: Page, productName: string): Promise<void> {
  const card = page.getByRole('article').filter({ hasText: productName }).first();
  await card.getByRole('button', { name: `More actions for ${productName}` }).click();
  await expect(page.getByRole('menu').first()).toBeVisible();
  // The card menu's current entry, through the helper every card spec shares.
  await pickCreateEvent(page, 'Create Meetup Event');
  await page.waitForURL(/\/events\/new\?draft=/u);
}

async function newMeetup(page: Page, label: string): Promise<string> {
  await page.goto('/');
  await createMeetupFromCard(page, listing.productName);
  await page.getByLabel('Title').fill(`${PREFIX} ${label} ${Date.now().toString(36)}`);
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.waitForURL(/\/events\/[0-9a-f-]{36}\/edit$/u);
  return /\/events\/([0-9a-f-]{36})\/edit$/u.exec(page.url())?.[1] ?? '';
}

test.describe('Meetup Invitation Style (TASK-172)', () => {
  test.describe.configure({ mode: 'serial' });

  test.beforeAll(async () => {
    test.skip(!(await apiIsUp()), API_REQUIRED);
    test.skip(!(await databaseIsLocal()), DATABASE_REQUIRED);
    themeMinimumBefore = await setGlobalConfig(THEME_MINIMUM, 0);
    themeMinimumSet = true;
    await cleanUpEvents(PREFIX);
    await cleanUp(PREFIX);
    listing = await seedListing({ prefix: PREFIX, open: true });
    await makeVenue(listing.businessId);
    await enableFlag('masonry_home_v2');
    await clearFeedOrderCache();
    for (const key of FLAGS) {
      flagsFound.set(key, await flagStateOf(key));
      await enableFlag(key);
    }
    mimeFound = await configValue(MIME_KEY);
    if (Array.isArray(mimeFound) && !mimeFound.includes('image/gif')) {
      await setConfig(MIME_KEY, [...(mimeFound as string[]), 'image/gif']);
    }
  });

  test.afterAll(async () => {
    if (!(await databaseIsLocal())) return;
    if (themeMinimumSet) await restoreGlobalConfig(THEME_MINIMUM, themeMinimumBefore);
    for (const [key, state] of flagsFound) await restoreFlagState(key, state);
    if (mimeFound === undefined) await clearConfig(MIME_KEY);
    else await setConfig(MIME_KEY, mimeFound);
    await revokeConsumerCapability('event.invitation_style.custom');
    await cleanUpEvents(PREFIX);
    await cleanUp(PREFIX);
    await cleanUpAccounts(PREFIX);
  });

  test('a template, saved and drawn; an animated poster kept', async ({ browser }) => {
    test.setTimeout(300_000);
    const context = await browser.newContext({ extraHTTPHeaders: EDGE });
    const page = await context.newPage();
    const account = freshAccount();
    account.displayName = `${PREFIX} Olive ${account.displayName}`;
    await registerThroughForm(page, account);
    const userId = await userIdByDisplayName(account.displayName);
    await allowEventCreation(userId, { dateMode: false });
    await grantConsumerCapability('event.invitation_style.custom', true, userId);

    const eventId = await newMeetup(page, 'supper');
    const editor = page.getByTestId('invitation-style-form');
    await expect(editor).toBeVisible();

    /* --- The library, narrowed by mood; Dinner previews at once ----------- */
    await editor.getByLabel('Mood').selectOption('elegant');
    const gallery = editor.getByRole('list', { name: 'Start from a template' });
    await gallery.getByRole('button', { name: 'Dinner' }).click();
    const preview = editor.getByTestId('invitation-style');
    await expect(preview).toHaveAttribute('data-effect', 'sparkles');
    await expect(preview).toHaveAttribute('data-font', 'classic');
    await expect(preview.locator('svg[data-art="candles"]')).toHaveCount(1);
    expect(await preview.evaluate((element) => getComputedStyle(element).backgroundColor)).toBe(
      'rgb(30, 27, 75)',
    );
    expect(await preview.evaluate((element) => getComputedStyle(element).color)).toBe(
      'rgb(255, 255, 255)',
    );

    const axe = await new AxeBuilder({ page })
      .include('[data-testid="invitation-style-form"]')
      .disableRules(['color-contrast'])
      .analyze();
    expect(axe.violations.map((violation) => violation.id)).toEqual([]);

    // The saved form calls router.refresh() after it says "Style saved."; a goto
    // made while that refresh is in flight is interrupted by it (WebKit, 243g CI).
    const refreshed = page.waitForResponse(
      async (response) =>
        response.request().method() === 'GET' &&
        new URL(response.url()).pathname === `/events/${eventId}/edit` &&
        (await response.request().headerValue('rsc')) === '1',
    );
    await editor.getByRole('button', { name: 'Save style' }).click();
    await expect(editor.getByText('Style saved.')).toBeVisible();
    await refreshed;
    expect(await invitationStyleRow(eventId)).toMatchObject({
      palette: 'midnight',
      custom_hue: null,
      font: 'classic',
      effect: 'sparkles',
      poster_media_id: null,
    });

    /* --- The event page draws it ----------------------------------------- */
    await expect(async () => {
      await page.goto(`/events/${eventId}`);
    }).toPass({ timeout: 20_000 });
    const frame = page.getByTestId('invitation-style');
    await expect(frame).toBeVisible();
    await expect(frame.getByRole('heading', { level: 1 })).toContainText(`${PREFIX} supper`);
    await expect(frame.locator('svg[data-art="candles"]')).toHaveCount(1);
    expect(await frame.evaluate((element) => getComputedStyle(element).backgroundColor)).toBe(
      'rgb(30, 27, 75)',
    );

    /* --- An animated poster, kept animated -------------------------------- */
    await page.goto(`/events/${eventId}/edit`);
    const uploaded = page.waitForResponse(
      (response) => response.url().endsWith('/api/media') && response.request().method() === 'POST',
    );
    await page
      .getByTestId('invitation-style-form')
      .getByLabel('Upload a poster')
      .setInputFiles({
        name: 'party.gif',
        mimeType: 'image/gif',
        buffer: await readFile(POSTER),
      });
    const response = await uploaded;
    expect(response.status()).toBe(201);
    const { id: posterId } = (await response.json()) as { id: string };
    const kept = await mediaVariantNames(posterId);
    expect(kept?.variants).toContain('animated');
    // The local file previews at once, before it is saved.
    await expect(
      page.getByTestId('invitation-style-form').getByTestId('invitation-poster'),
    ).toBeVisible();

    await page
      .getByTestId('invitation-style-form')
      .getByRole('button', { name: 'Save style' })
      .click();
    await expect(page.getByTestId('invitation-style-form').getByText('Style saved.')).toBeVisible();
    expect((await invitationStyleRow(eventId))?.poster_media_id).toBe(posterId);
    if (kept?.status !== 'approved') {
      // Not approved yet: the event page keeps the template's artwork (q1273's rule).
      await page.goto(`/events/${eventId}`);
      await expect(
        page.getByTestId('invitation-style').locator('svg[data-art="candles"]'),
      ).toHaveCount(1);
    }
    await context.close();
  });

  test('without the plan, the custom colour and poster are locked; a template is free', async ({
    browser,
  }) => {
    test.setTimeout(240_000);
    await revokeConsumerCapability('event.invitation_style.custom');
    const context = await browser.newContext({ extraHTTPHeaders: EDGE });
    const page = await context.newPage();
    const account = freshAccount();
    account.displayName = `${PREFIX} Femi ${account.displayName}`;
    await registerThroughForm(page, account);
    await allowEventCreation(await userIdByDisplayName(account.displayName), { dateMode: false });

    const eventId = await newMeetup(page, 'picnic');
    const editor = page.getByTestId('invitation-style-form');
    await expect(editor.getByLabel('Custom colour')).toBeDisabled();
    await expect(editor.getByLabel('Upload a poster')).toBeDisabled();
    await expect(
      editor.getByText('A custom colour or poster isn’t included in your plan.'),
    ).toBeVisible();

    await editor
      .getByRole('list', { name: 'Start from a template' })
      .getByRole('button', { name: 'Picnic' })
      .click();
    await editor.getByRole('button', { name: 'Save style' }).click();
    await expect(editor.getByText('Style saved.')).toBeVisible();
    expect(await invitationStyleRow(eventId)).toMatchObject({ palette: 'mint', font: 'script' });
    await context.close();
  });
});
