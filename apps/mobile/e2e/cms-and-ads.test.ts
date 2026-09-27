/**
 * TASK-094h on the phone — the CMS, legal consent and ad slots (`CMS-1`,
 * `ADS-1`, `ADS-2`).
 *
 * Asserted against what the server stored or served, never only the screen:
 *
 * 1. New terms marked `requiresAcceptance` draw the consent prompt on Home;
 *    accepting stores a `legal_acceptances` row with `platform = 'android'`
 *    (the phone names itself, `lib/platform.ts`) and the prompt goes away.
 * 2. The `mobile` menu an editor published — its one item targeted at
 *    `android` and `ios` only, so it is drawn only because the phone named its
 *    platform (q505) — appears on the Profile tab and opens a CMS page at
 *    `/p/:slug` (q734: the phone had no screen there); the legal document opens
 *    from Settings ▸ Legal and states its version.
 * 3. A listing's product feed is served another listing's promoted product,
 *    labelled Sponsored; tapping it opens the promoted product and the API
 *    recorded the click (`ads:ic:*`, `ClickService`'s first-click marker); a
 *    signed-in viewer is offered Remove ads, which opens the store's plan
 *    screen (the prompt cannot be carried there, q819/q852).
 * 4. A viewer whose plan grants `ads.free` is told so, and served nothing.
 *
 * CMS documents are written through `/admin/cms/*` with an editor's token
 * (never `psql`), and the singletons (the `mobile` menu, the terms) are
 * **unpublished** afterwards so no other suite meets a prompt or a menu.
 *
 * ## What it needs
 *
 * `api-core` and the device recipe in the README (embedded-bundle APK,
 * `-c android.attached.debug`, `adb reverse tcp:3001 tcp:3001`). Without the
 * stack every case skips with the commands. Plain-value assertions use
 * `node:assert`: under Detox the global `expect` is Detox's element matcher.
 */

import { strict as assert } from 'node:assert';

import { by, device, element, waitFor } from 'detox';
import { AD_PLACEMENTS, CMS_VISIBLE_TO_ANYONE } from '@jeiger/contracts';

import {
  STACK_REQUIRED,
  adClickMarkers,
  clearConfigValue,
  cleanUpBusinesses,
  cleanUpSponsored,
  disableFlag,
  enableFlag,
  flagIsEnabled,
  freshOrganizer,
  grantConsumerCapability,
  grantInternalRole,
  legalAcceptancesOf,
  plantSponsoredProduct,
  publishCms,
  revokeConsumerCapability,
  seedBusiness,
  setConfigValue,
  stackIsReady,
  unpublishCms,
  type Organizer,
  type SponsoredProduct,
} from './support/fixtures';

const TIMEOUT = 30_000;
const PREFIX = 'p94h';
const RUN = Date.now().toString(36);
const SLUG = `p94h-${RUN}`;
const HEADLINE = `p94h Half-price pastries ${RUN}`;
const TERMS_TITLE = `Terms ${RUN}`;
const MENU_ITEM = 'p94h-help';

/** The product feed open, one slot, no frequency cap (the web spec's inventory). */
const INVENTORY = Object.fromEntries(
  AD_PLACEMENTS.map((placement) => [
    placement,
    {
      enabled: placement === 'product_feed',
      slots: placement === 'product_feed' ? 1 : 0,
      frequencyCapPerDay: null,
      bidModels: ['cpc'],
    },
  ]),
);

async function eventually<T>(read: () => Promise<T>, ok: (value: T) => boolean): Promise<T> {
  const until = Date.now() + TIMEOUT;
  let value = await read();
  while (!ok(value) && Date.now() < until) {
    // oxlint-disable-next-line no-await-in-loop -- a poll, one read at a time.
    await new Promise((resolve) => setTimeout(resolve, 500));
    // oxlint-disable-next-line no-await-in-loop -- see above.
    value = await read();
  }
  return value;
}

/** Open a link the way a notification does, on a fresh launch (the session survives). */
async function openFresh(url: string): Promise<void> {
  await device.launchApp({ newInstance: true, url });
}

/** Scroll a screen until the element is on screen. */
async function scrollTo(testID: string, list: string): Promise<void> {
  await waitFor(element(by.id(testID)))
    .toBeVisible()
    .whileElement(by.id(list))
    .scroll(300, 'down');
}

/** The listing, re-opened until the ad server's candidate cache has the planted row. */
async function openListingUntil(slug: string, testID: string): Promise<void> {
  const until = Date.now() + TIMEOUT * 2;
  for (;;) {
    // oxlint-disable-next-line no-await-in-loop -- one launch at a time.
    await openFresh(`jeiger://biz/${slug}`);
    try {
      // oxlint-disable-next-line no-await-in-loop -- see above.
      await scrollTo(testID, 'business-screen');
      return;
    } catch (caught) {
      if (Date.now() > until) throw caught;
    }
  }
}

describe('TASK-094h on the phone — CMS, legal consent and ad slots', () => {
  let ready = false;
  let me: Organizer;
  let editor: Organizer;
  let host: { id: string; slug: string };
  let sponsored: SponsoredProduct;
  let termsVersion = 0;
  const published: string[] = [];
  const flagsWere: Record<string, boolean> = {};

  beforeAll(async () => {
    ready = await stackIsReady();
    if (!ready) return;
    await cleanUpSponsored(PREFIX);

    host = await seedBusiness(`${PREFIX}host`);
    sponsored = await plantSponsoredProduct({
      prefix: PREFIX,
      headline: HEADLINE,
      placements: ['product_feed'],
    });
    for (const flag of ['ads', 'ads_free_upsell']) {
      // oxlint-disable-next-line no-await-in-loop -- two flags, in order.
      flagsWere[flag] = await flagIsEnabled(flag);
      // oxlint-disable-next-line no-await-in-loop -- see above.
      await enableFlag(flag);
    }
    await setConfigValue('ads.inventory', INVENTORY);
    await setConfigValue('ads.cache_seconds', 1);

    me = await freshOrganizer(`${PREFIX}-me`);
    editor = await freshOrganizer(`${PREFIX}-ed`);
    // `super_admin` holds `permission.cms.manage` (§35's column is "Super Admin").
    await grantInternalRole(editor.userId, 'super_admin');

    published.push(
      await publishCms(editor.accessToken, 'legal', 'terms', {
        requiresAcceptance: true,
        locales: {
          en: {
            title: TERMS_TITLE,
            blocks: [{ type: 'paragraph', text: `Terms written for run ${RUN}.` }],
            seo: { title: null, description: null },
            changeSummary: `What changed in run ${RUN}.`,
          },
        },
      }),
      await publishCms(editor.accessToken, 'page', SLUG, {
        kind: 'help',
        locales: {
          en: {
            title: `Help ${RUN}`,
            summary: 'Answers for phones.',
            blocks: [
              { type: 'heading', level: 2, text: 'Getting started' },
              { type: 'faq', question: 'Is it on my phone?', answer: `Yes, run ${RUN}.` },
            ],
            seo: { title: null, description: null },
          },
        },
        ogMediaId: null,
        noindex: true,
      }),
      await publishCms(editor.accessToken, 'nav_menu', 'mobile', {
        items: [
          {
            id: MENU_ITEM,
            parentId: null,
            icon: 'star',
            href: `/p/${SLUG}`,
            labels: { en: `Help ${RUN}` },
            // Drawn only for a request that names a phone platform (q505).
            visibility: { ...CMS_VISIBLE_TO_ANYONE, platforms: ['android', 'ios'] },
          },
        ],
      }),
    );

    await device.launchApp({ newInstance: true, permissions: { notifications: 'YES' } });
    await waitFor(element(by.id('login-screen')))
      .toBeVisible()
      .withTimeout(TIMEOUT);
    await element(by.id('login-email')).replaceText(me.email);
    await element(by.id('login-password')).replaceText(me.password);
    await element(by.id('login-submit')).tap();
    await waitFor(element(by.id('home-screen')))
      .toBeVisible()
      .withTimeout(TIMEOUT);
  });

  afterAll(async () => {
    if (!ready) return;
    await Promise.all(published.map(async (id) => unpublishCms(editor.accessToken, id)));
    for (const [flag, was] of Object.entries(flagsWere)) {
      // oxlint-disable-next-line no-await-in-loop -- restore in order.
      if (!was) await disableFlag(flag);
    }
    await clearConfigValue('ads.inventory');
    await clearConfigValue('ads.cache_seconds');
    await revokeConsumerCapability('ads.free', me.userId);
    await cleanUpSponsored(PREFIX);
    await cleanUpBusinesses(`${PREFIX}host`);
  });

  it('asks for new terms on Home, and stores the acceptance as the phone’s', async () => {
    if (!ready) {
      console.warn(`Skipped\n${STACK_REQUIRED}`);
      return;
    }
    await waitFor(element(by.id('legal-consent-terms')))
      .toBeVisible()
      .withTimeout(TIMEOUT);
    await waitFor(element(by.text(`What changed in run ${RUN}.`)))
      .toBeVisible()
      .withTimeout(TIMEOUT);

    await element(by.id('legal-consent-accept-terms')).tap();
    const rows = await eventually(
      () => legalAcceptancesOf(me.userId, 'terms'),
      (found) => found.length === 1,
    );
    assert.equal(rows.length, 1, 'one acceptance stored');
    assert.equal(rows[0]?.platform, 'android', 'recorded as the phone');
    termsVersion = rows[0]?.version ?? 0;
    assert.ok(termsVersion > 0);

    await waitFor(element(by.id('legal-consent')))
      .not.toBeVisible()
      .withTimeout(TIMEOUT);
  });

  it('draws the platform-targeted menu on Profile, opens its CMS page, and the legal text', async () => {
    if (!ready) {
      console.warn(`Skipped\n${STACK_REQUIRED}`);
      return;
    }
    await element(by.id('tab-profile')).tap();
    await scrollTo(`cms-menu-${MENU_ITEM}`, 'profile-scroll');
    await element(by.id(`cms-menu-${MENU_ITEM}`)).tap();

    await waitFor(element(by.id(`cms-page-${SLUG}`)))
      .toBeVisible()
      .withTimeout(TIMEOUT);
    await element(by.text('Is it on my phone?')).tap();
    await waitFor(element(by.text(`Yes, run ${RUN}.`)))
      .toBeVisible()
      .withTimeout(TIMEOUT);

    await openFresh('jeiger://legal/terms');
    await waitFor(element(by.id(`legal-document-terms-v${String(termsVersion)}`)))
      .toBeVisible()
      .withTimeout(TIMEOUT);
    await waitFor(element(by.text(`Terms written for run ${RUN}.`)))
      .toBeVisible()
      .withTimeout(TIMEOUT);
  });

  it('serves a labelled unit on a listing, records the click, and offers Remove ads', async () => {
    if (!ready) {
      console.warn(`Skipped\n${STACK_REQUIRED}`);
      return;
    }
    await openListingUntil(host.slug, 'ad-unit');
    await waitFor(element(by.label(`Sponsored: ${HEADLINE}`)))
      .toBeVisible()
      .withTimeout(TIMEOUT);

    const before = await adClickMarkers();
    await element(by.id('ad-unit')).tap();
    await waitFor(element(by.id('product-screen')))
      .toBeVisible()
      .withTimeout(TIMEOUT);
    const after = await eventually(adClickMarkers, (keys) => keys.size > before.size);
    assert.ok(
      [...after].some((key) => !before.has(key)),
      'the API recorded a click marker for the tap',
    );

    await openListingUntil(host.slug, 'remove-ads');
    await element(by.id('remove-ads')).tap();
    // The plan screen (TASK-094i), where every upgrade prompt now lands.
    await waitFor(element(by.id('plans-screen')))
      .toBeVisible()
      .withTimeout(TIMEOUT);
    // The prompt adds one sentence and is sent nowhere (q852).
    await waitFor(element(by.id('plans-ad-note')))
      .toExist()
      .withTimeout(TIMEOUT);
    assert.ok(sponsored.productId.length > 0);
  });

  it('tells a viewer whose plan grants ads.free, and serves nothing', async () => {
    if (!ready) {
      console.warn(`Skipped\n${STACK_REQUIRED}`);
      return;
    }
    await grantConsumerCapability('ads.free', true, me.userId);
    await openListingUntil(host.slug, 'ad-free-note');
    await waitFor(element(by.id('ad-unit')))
      .not.toExist()
      .withTimeout(TIMEOUT);
  });
});
