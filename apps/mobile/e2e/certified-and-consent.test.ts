/**
 * The Certified Partner badge, the fair-price estimate and the data licensing
 * consent switch on the phone (TASK-106h · `MON-3`; PRD §12 q1101, q1117).
 *
 * What a device proves: the phone parses the listing **as the running API
 * publishes it** (`badges`, `certifiedPrograms`, `region` — P89's lesson: a
 * schema the projection outgrew refused every listing, and only a device run
 * showed it), draws the program's own label, reads the public ranges for the
 * listing's country (the USD ones, never the GBP one) and drops both the
 * label and the ranges on the next read after a suspension, with no cache to
 * wait out. On Privacy, a person who never answered sees the basis's rule,
 * and each turn of the switch is **their answer, stored** — asserted in the
 * `data_licensing_consents` row.
 *
 * What it does not: the search card's label (the listing would have to be
 * indexed; `test/p106h-screens.test.tsx` holds the card to the rule, and the
 * web spec proved the API decorates the card at query time), and changing the
 * basis (the web spec does, against the same route).
 *
 * Planted: the open program, its ranges and the certification (an
 * administrator's builder, audit and decision — TASK-106f's spec drives
 * those), and the suspension as a row update. Nothing append-only is left.
 */

import { strict as assert } from 'node:assert';
import { by, device, element, waitFor } from 'detox';

import {
  cleanUpDataLicensingConsents,
  closeCertifiedListings,
  dataLicensingBasis,
  dataLicensingConsentOf,
  freshOrganizer,
  openCertifiedListing,
  setCertificationState,
  stackIsReady,
  STACK_REQUIRED,
  type CertifiedListing,
  type Organizer,
} from './support/fixtures';

const TIMEOUT = 30_000;
const PREFIX = 'p106h';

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

/** Scroll a screen until the element is on screen. */
async function scrollTo(testID: string, list: string): Promise<void> {
  await waitFor(element(by.id(testID)))
    .toBeVisible()
    .whileElement(by.id(list))
    .scroll(300, 'down');
}

describe('TASK-106h on the phone — the certified badge, fair prices and consent', () => {
  let ready = false;
  let me: Organizer;
  let listing: CertifiedListing;
  let basis: 'opt_in' | 'opt_out' = 'opt_in';

  beforeAll(async () => {
    ready = await stackIsReady();
    if (!ready) return;
    await closeCertifiedListings(PREFIX);
    listing = await openCertifiedListing(PREFIX);
    me = await freshOrganizer(`${PREFIX}-me`);
    basis = await dataLicensingBasis();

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
    await closeCertifiedListings(PREFIX);
    await cleanUpDataLicensingConsents([me.userId]);
  });

  it('labels the listing with its program and shows the ranges for its country', async () => {
    if (!ready) {
      console.warn(`Skipped\n${STACK_REQUIRED}`);
      return;
    }
    await device.launchApp({ newInstance: true, url: `jeiger://biz/${listing.slug}` });
    await waitFor(element(by.id('biz-certified-0')))
      .toBeVisible()
      .withTimeout(TIMEOUT);
    await waitFor(element(by.text('Certified Plumber')))
      .toExist()
      .withTimeout(TIMEOUT);

    const block = `biz-fair-price-${listing.programId}`;
    await scrollTo(`${block}-drain`, 'business-screen');
    await waitFor(element(by.label('Unclog a drain: $120.00 – $250.00')))
      .toExist()
      .withTimeout(TIMEOUT);
    await waitFor(element(by.label('Replace a tap: $80.00')))
      .toExist()
      .withTimeout(TIMEOUT);
    // The GBP range is the program's, for another country: never this listing's.
    await waitFor(element(by.id(`${block}-boiler`)))
      .not.toExist()
      .withTimeout(TIMEOUT);
    // Request Quote is keyed on the `raq` attribute this listing does not declare.
    await waitFor(element(by.id('biz-fair-price-quote')))
      .not.toExist()
      .withTimeout(TIMEOUT);
  });

  it('drops the label and the ranges on the next read after a suspension', async () => {
    if (!ready) return;
    await setCertificationState(listing.certificationId, 'suspended');
    await device.launchApp({ newInstance: true, url: `jeiger://biz/${listing.slug}` });
    await waitFor(element(by.id('biz-share')))
      .toExist()
      .withTimeout(TIMEOUT);
    await waitFor(element(by.id('biz-certified-0')))
      .not.toExist()
      .withTimeout(TIMEOUT);
    await waitFor(element(by.id('biz-fair-price')))
      .not.toExist()
      .withTimeout(TIMEOUT);
  });

  it('stores each turn of the consent switch as the person’s own answer', async () => {
    if (!ready) return;
    assert.equal(await dataLicensingConsentOf(me.userId), null, 'a fresh account never answered');

    await device.launchApp({ newInstance: true, url: 'jeiger://settings/privacy' });
    await waitFor(element(by.id('privacy-screen')))
      .toExist()
      .withTimeout(TIMEOUT);
    await scrollTo('data-licensing-consent', 'privacy-scroll');
    await waitFor(element(by.id(`data-licensing-consent-state-silent_${basis}`)))
      .toExist()
      .withTimeout(TIMEOUT);

    // Under opt_in silence is "not counted", so the first turn says yes; under
    // opt_out it is "counted", so the first turn says no.
    const first = basis === 'opt_in';
    await element(by.id('data-licensing-consent')).tap();
    await waitFor(element(by.id(`data-licensing-consent-state-${first ? 'said_yes' : 'said_no'}`)))
      .toExist()
      .withTimeout(TIMEOUT);
    assert.equal(
      await eventually(
        async () => dataLicensingConsentOf(me.userId),
        (value) => value === first,
      ),
      first,
    );

    await element(by.id('data-licensing-consent')).tap();
    await waitFor(element(by.id(`data-licensing-consent-state-${first ? 'said_no' : 'said_yes'}`)))
      .toExist()
      .withTimeout(TIMEOUT);
    assert.equal(
      await eventually(
        async () => dataLicensingConsentOf(me.userId),
        (value) => value === !first,
      ),
      !first,
    );

    // Read back from the API on a fresh launch: the stored answer, not the screen's memory.
    await device.launchApp({ newInstance: true, url: 'jeiger://settings/privacy' });
    await scrollTo('data-licensing-consent', 'privacy-scroll');
    await waitFor(element(by.id(`data-licensing-consent-state-${first ? 'said_no' : 'said_yes'}`)))
      .toExist()
      .withTimeout(TIMEOUT);
  });
});
