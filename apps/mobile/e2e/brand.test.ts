/**
 * A white-label brand's own build on a device (TASK-107h · `MON-4`; ADR-011
 * §2, ADR-170 §2).
 *
 * **Run against a brand build**: the APK bundled with `EXPO_PUBLIC_BRAND` set
 * (the README's recipe), and this spec run with the same value in its
 * environment — it skips, saying so, otherwise.
 *
 * What a device proves: the brand's app names its storefront on **every**
 * call of the running bundle, so the API answers as the brand — `GET /brand`
 * parsed as the running API publishes it, its name drawn on the sign-in
 * screen and the home screen, before and after a sign-in; an account made on
 * the brand's storefront signs in and **stays** signed in (its token is
 * refused on any call that went out without the header, which would sign the
 * phone out), and a core account is refused with the API's own sentence.
 *
 * What it does not: the colours (a device has no assertion on paint;
 * `test/p107h-brand.test.tsx` and `packages/ui-native/test/brand-theme.test.tsx`
 * hold the cascade, mutation-checked), the logo (no CDN object here), and the
 * store identity of a brand build (q1203).
 *
 * Planted: the brand, its theme rows and `white_label` on — read first and
 * put back exactly; the brand is suspended at the end, never retired, so the
 * fixed slug a build bakes in can open again on the next run.
 */

import { strict as assert } from 'node:assert';
import { by, device, element, waitFor } from 'detox';

import {
  closeBrandBuild,
  enableFlagUntargeted,
  flagRowOf,
  freshBrandAccount,
  freshOrganizer,
  homeBrandOf,
  openBrandBuild,
  restoreFlagRow,
  stackIsReady,
  STACK_REQUIRED,
  type FlagRow,
  type Organizer,
} from './support/fixtures';

const TIMEOUT = 30_000;
const BRAND = process.env['EXPO_PUBLIC_BRAND'];
const NAME = 'Northwind Market';
const SETTINGS = { 'site.name': NAME, 'site.brand_colors': { brand: '#0b6e4f' } };

async function signIn(who: Organizer): Promise<void> {
  await device.launchApp({ newInstance: true, delete: false });
  await waitFor(element(by.id('login-screen')))
    .toBeVisible()
    .withTimeout(TIMEOUT);
  await element(by.id('login-email')).replaceText(who.email);
  await element(by.id('login-password')).replaceText(who.password);
  await element(by.id('login-submit')).tap();
}

describe('TASK-107h on the phone — a brand build', () => {
  let ready = false;
  let flag: FlagRow | undefined;
  let member: Organizer;
  let core: Organizer;

  beforeAll(async () => {
    ready = BRAND !== undefined && (await stackIsReady());
    if (!ready) return;
    flag = await flagRowOf('white_label');
    await enableFlagUntargeted('white_label');
    await openBrandBuild({ slug: BRAND!, name: NAME, settings: SETTINGS });
    member = await freshBrandAccount('p107h-member', BRAND!);
    core = await freshOrganizer('p107h-core');
    assert.equal(await homeBrandOf(member.userId), BRAND);
    assert.equal(await homeBrandOf(core.userId), null);
  });

  afterAll(async () => {
    if (!ready) return;
    await closeBrandBuild(BRAND!, Object.keys(SETTINGS));
    if (flag !== undefined) await restoreFlagRow('white_label', flag);
  });

  it("draws the brand's name on the sign-in screen", async () => {
    if (!ready) {
      console.warn(
        BRAND === undefined
          ? 'Skipped: run against a brand build with EXPO_PUBLIC_BRAND set (README).'
          : `Skipped\n${STACK_REQUIRED}`,
      );
      return;
    }
    await device.launchApp({ newInstance: true, permissions: { notifications: 'YES' } });
    await waitFor(element(by.id('login-screen')))
      .toBeVisible()
      .withTimeout(TIMEOUT);
    await waitFor(element(by.text(`${NAME} — local places, real plans.`)))
      .toBeVisible()
      .withTimeout(TIMEOUT);
    await waitFor(element(by.id('brand-mark-wordmark')))
      .toExist()
      .withTimeout(TIMEOUT);
  });

  it("refuses a core account with the API's sentence", async () => {
    if (!ready) return;
    await signIn(core);
    await waitFor(element(by.text('This account belongs to another storefront. Sign in there.')))
      .toBeVisible()
      .withTimeout(TIMEOUT);
    await waitFor(element(by.id('login-screen')))
      .toBeVisible()
      .withTimeout(TIMEOUT);
  });

  it("signs in the brand's own account and keeps it, the home screen the brand's", async () => {
    if (!ready) return;
    await signIn(member);
    await waitFor(element(by.id('home-screen')))
      .toBeVisible()
      .withTimeout(TIMEOUT);
    await waitFor(element(by.text(NAME)))
      .toBeVisible()
      .withTimeout(TIMEOUT);
    // A fresh process: the session from the keychain, every call naming the
    // brand — one that did not would have its token refused and the phone
    // would be back on the sign-in screen.
    await device.launchApp({ newInstance: true });
    await waitFor(element(by.id('home-screen')))
      .toBeVisible()
      .withTimeout(TIMEOUT);
    await element(by.id('feed-refresh')).tap();
    await waitFor(element(by.id('home-screen')))
      .toBeVisible()
      .withTimeout(TIMEOUT);
    await waitFor(element(by.id('login-screen')))
      .not.toExist()
      .withTimeout(5_000);
  });
});
