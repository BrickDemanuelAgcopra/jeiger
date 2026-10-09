/**
 * Affiliate links on the phone (TASK-106s · `MON-4`; ADR-164 §3, PRD §12 q1139).
 *
 * What a device proves: the shared `https://jeiger.com/a/<code>` — typed the
 * way a person might (lower case, a dash) — opens `app/a/[code].tsx`, which
 * records the click **as the running API answers it** (`surface = 'phone'`, the
 * contract's 30-day window, nobody's account) and lands on the product; the id
 * waits in the secure store, and signing in claims it for that account. Signed
 * in, the click is claimed at once. A code nobody minted lands on the
 * sentence and records nothing.
 *
 * What it does not: the OS association itself. Detox hands the URL to the app
 * (`launchApp({ url })`), so neither `apple-app-site-association` nor Android's
 * `autoVerify` against `jeiger.com` is exercised — no local domain can serve
 * them to a device. `apps/web`'s `app-links.test.ts` holds `/a/*` in the
 * association and `test/p106s-affiliate.test.tsx` holds the parse.
 *
 * Planted: a published listing, its product, and an active partner, contract
 * and link (an administrator's console leaves them — TASK-106l). The
 * `affiliates` flag row is saved and restored.
 */

import { strict as assert } from 'node:assert';
import { by, device, element, waitFor } from 'detox';

import {
  affiliateClicksOf,
  cleanUpAffiliates,
  cleanUpBusinesses,
  enableFlagUntargeted,
  flagRowOf,
  freshOrganizer,
  plantAffiliateLink,
  plantProduct,
  restoreFlagRow,
  seedBusiness,
  stackIsReady,
  STACK_REQUIRED,
  type FlagRow,
  type Organizer,
  type PlantedAffiliateLink,
} from './support/fixtures';

const TIMEOUT = 30_000;
const PREFIX = 'p106s';
const PRODUCT = `${PREFIX} Lemon Tart`;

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

/** The shared address, written the way somebody retyping it might. */
function sharedUrl(code: string): string {
  return `https://jeiger.com/a/${code.slice(0, 5).toLowerCase()}-${code.slice(5).toLowerCase()}`;
}

describe('TASK-106s on the phone — affiliate links', () => {
  let ready = false;
  let me: Organizer;
  let link: PlantedAffiliateLink;
  let flag: FlagRow | undefined;

  beforeAll(async () => {
    ready = await stackIsReady();
    if (!ready) return;
    await cleanUpAffiliates(PREFIX);
    await cleanUpBusinesses(PREFIX);
    flag = await flagRowOf('affiliates');
    await enableFlagUntargeted('affiliates');
    const business = await seedBusiness(PREFIX);
    const productId = await plantProduct(business.id, PRODUCT);
    link = await plantAffiliateLink({ prefix: PREFIX, businessId: business.id, productId });
    me = await freshOrganizer(`${PREFIX}-me`);
  });

  afterAll(async () => {
    if (!ready) return;
    await cleanUpAffiliates(PREFIX);
    await cleanUpBusinesses(PREFIX);
    if (flag !== undefined) await restoreFlagRow('affiliates', flag);
  });

  it('keeps a signed-out click until sign-in, then claims it for the account', async () => {
    if (!ready) {
      console.warn(`Skipped\n${STACK_REQUIRED}`);
      return;
    }
    // Detox's session install is a clean app: nobody is signed in.
    await device.launchApp({ newInstance: true, url: sharedUrl(link.code) });
    await waitFor(element(by.text(PRODUCT)))
      .toBeVisible()
      .withTimeout(TIMEOUT);

    const followed = await eventually(
      () => affiliateClicksOf(link.linkId),
      (rows) => rows.length === 1,
    );
    assert.deepEqual(followed, [{ userId: null, surface: 'phone', windowDays: 30 }]);

    await device.launchApp({ newInstance: true });
    await waitFor(element(by.id('login-screen')))
      .toBeVisible()
      .withTimeout(TIMEOUT);
    await element(by.id('login-email')).replaceText(me.email);
    await element(by.id('login-password')).replaceText(me.password);
    await element(by.id('login-submit')).tap();
    await waitFor(element(by.id('home-screen')))
      .toBeVisible()
      .withTimeout(TIMEOUT);

    const claimed = await eventually(
      () => affiliateClicksOf(link.linkId),
      (rows) => rows[0]?.userId === me.userId,
    );
    assert.equal(claimed.length, 1);
    assert.equal(claimed[0]?.userId, me.userId);
  });

  it('claims a signed-in click at once', async () => {
    if (!ready) return;
    await device.launchApp({ newInstance: true, url: sharedUrl(link.code) });
    await waitFor(element(by.text(PRODUCT)))
      .toBeVisible()
      .withTimeout(TIMEOUT);

    const rows = await eventually(
      () => affiliateClicksOf(link.linkId),
      (found) => found.length === 2 && found[1]?.userId === me.userId,
    );
    assert.equal(rows.length, 2);
    assert.deepEqual(rows[1], { userId: me.userId, surface: 'phone', windowDays: 30 });
  });

  it('lands a code nobody minted on the sentence and records nothing', async () => {
    if (!ready) return;
    await device.launchApp({ newInstance: true, url: 'https://jeiger.com/a/ZZZZZZZZZZ' });
    await waitFor(element(by.id('affiliate-link-unavailable')))
      .toBeVisible()
      .withTimeout(TIMEOUT);
    await waitFor(element(by.text('The link you followed is no longer active.')))
      .toBeVisible()
      .withTimeout(TIMEOUT);
    assert.equal((await affiliateClicksOf(link.linkId)).length, 2);
  });
});
