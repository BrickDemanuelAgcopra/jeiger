/**
 * Analytics ▸ Referrals and reported orders (TASK-339 · `MON-6`): the parts a
 * test can hold still without a server.
 *
 * 1. every value a row may carry has a label in **both** languages, read from
 *    the contracts catalogues, so a new surface or standing cannot ship as a
 *    bare key;
 * 2. the page asks the permission its three routes ask, read from the
 *    controllers' own source;
 * 3. the screen names nobody and has no verb on it.
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  ORDERING_MODES,
  ORDER_REFERRAL_SURFACES,
  OUTBOUND_CLICK_KINDS,
  OUTBOUND_CLICK_SURFACES,
  REPORTED_ORDER_STANDINGS,
} from '@jeiger/contracts';

import { REFERRALS_SECTION, REPORTED_ORDER_TONES, shownOf } from '@/lib/referral-lists';

import en from '../../messages/en.json';
import es from '../../messages/es.json';

const ROOT = resolve(import.meta.dirname, '../..');
const API = resolve(ROOT, '../api/src/modules');
const PAGE = readFileSync(
  resolve(ROOT, 'src/app/(dashboard)/b/[businessId]/analytics/referrals/page.tsx'),
  'utf8',
);

describe('the labels of a row', () => {
  it.each([
    ['en', en.analytics.referrals],
    ['es', es.analytics.referrals],
  ] as const)('exist for every catalogued value (%s)', (_locale, messages) => {
    expect(Object.keys(messages.mode).toSorted()).toEqual([...ORDERING_MODES].toSorted());
    expect(Object.keys(messages.surfaces).toSorted()).toEqual(
      [...ORDER_REFERRAL_SURFACES].toSorted(),
    );
    expect(Object.keys(messages.clickSurfaces).toSorted()).toEqual(
      [...OUTBOUND_CLICK_SURFACES].toSorted(),
    );
    expect(Object.keys(messages.standing).toSorted()).toEqual(
      [...REPORTED_ORDER_STANDINGS].toSorted(),
    );
    expect(Object.keys(messages.clicks.kind).toSorted()).toEqual(
      [...OUTBOUND_CLICK_KINDS].toSorted(),
    );
  });

  it('gives every standing a tone', () => {
    expect(Object.keys(REPORTED_ORDER_TONES).toSorted()).toEqual(
      [...REPORTED_ORDER_STANDINGS].toSorted(),
    );
  });

  it('says "the newest N of M" only when there are more rows than were read', () => {
    expect(shownOf(0, 0)).toBe('all');
    expect(shownOf(3, 3)).toBe('all');
    expect(shownOf(50, 51)).toBe('newest');
  });
});

describe('the page and its routes', () => {
  it('asks permission.business.analytics, which is what all three routes ask at the business', () => {
    expect(PAGE).toContain("const ANALYTICS = 'permission.business.analytics';");
    const ordering = readFileSync(
      resolve(API, 'restaurant/ordering/ordering-referrals.controller.ts'),
      'utf8',
    );
    expect(ordering).toContain("const ANALYTICS = 'permission.business.analytics' as const;");
    expect(ordering.match(/^ {2}@RequiresPermission\(ANALYTICS, AT_BUSINESS\)$/gmu)).toHaveLength(
      2,
    );
    const clicks = readFileSync(
      resolve(API, 'monetization/click-outs/click-outs.controller.ts'),
      'utf8',
    );
    expect(clicks).toMatch(
      /@Get\(\)\n {2}@ApiBearerAuth\(\)\n {2}@RequiresPermission\('permission\.business\.analytics', \{ scopeParam: 'businessId' \}\)/u,
    );
  });

  it('is a sub-page of Analytics', () => {
    expect(REFERRALS_SECTION).toBe('analytics/referrals');
  });

  it('has no verb on it, and no column for a person', () => {
    // The component itself, without the header comment that explains what is absent.
    const body = PAGE.slice(PAGE.indexOf('export default'));
    expect(body.length).toBeGreaterThan(1000);
    expect(body).not.toMatch(/<form|<button|<Button|ActionForm|action=/u);
    expect(body).not.toMatch(/userId|email|customer|commission/iu);
  });
});
