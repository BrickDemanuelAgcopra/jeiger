/**
 * Handing a unit's id to the advertiser, and a card's creative (q987, q996 ·
 * `ADS-3`; ADR-144 §5, ADR-145 §3).
 */

import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  AD_UNIT_PARAM,
  AdCoBrandSchema,
  adCardPromotionOf,
  adUnitParamOf,
  handoffUnitOf,
  trackingPhoneHref,
  websiteWithAdUnit,
  withAdUnit,
} from '../src/index.js';

const UNIT = 'AbCdEfGhIjKlMnOpQrSt_-';
const OWNER = '00000000-0000-4000-8000-000000000001';

describe('which unit hands its id on', () => {
  it('an organization’s unit from the serve, and no other owner’s', () => {
    expect(handoffUnitOf({ impressionId: UNIT, owner: { type: 'organization', id: OWNER } })).toBe(
      UNIT,
    );
    for (const type of ['business', 'organizer'] as const) {
      expect(handoffUnitOf({ impressionId: UNIT, owner: { type, id: OWNER } })).toBeUndefined();
    }
  });

  it('a card’s ad only when it carries a creative (an organization’s, `cardTrackingOf`)', () => {
    const creative = { headline: 'h', body: null, cta: 'view' as const, coBrand: null };
    expect(handoffUnitOf({ impressionId: UNIT, creative })).toBe(UNIT);
    expect(handoffUnitOf({ impressionId: UNIT })).toBeUndefined();
    expect(handoffUnitOf({ impressionId: UNIT, trackingPhone: '+442071230000' })).toBeUndefined();
    expect(handoffUnitOf(undefined)).toBeUndefined();
  });
});

describe('the parameter', () => {
  it('reads only a well-formed unit id', () => {
    expect(adUnitParamOf(UNIT)).toBe(UNIT);
    for (const bad of [
      undefined,
      null,
      '',
      'short',
      `${UNIT}x`,
      'AbCdEfGhIjKlMnOpQrSt%2',
      [UNIT],
    ]) {
      expect(adUnitParamOf(bad)).toBeUndefined();
    }
  });

  it('is added to an in-app path before its fragment, replacing an earlier one', () => {
    expect(withAdUnit('/businesses/x', UNIT)).toBe(`/businesses/x?${AD_UNIT_PARAM}=${UNIT}`);
    expect(withAdUnit('/biz/x/products?via=ad#tea', UNIT)).toBe(
      `/biz/x/products?via=ad&${AD_UNIT_PARAM}=${UNIT}#tea`,
    );
    expect(withAdUnit(`/biz/x?${AD_UNIT_PARAM}=old&via=ad`, UNIT)).toBe(
      `/biz/x?${AD_UNIT_PARAM}=${UNIT}&via=ad`,
    );
    expect(withAdUnit('/biz/x', undefined)).toBe('/biz/x');
  });

  it('is added to an http(s) website only, and is read back from it', () => {
    expect(websiteWithAdUnit('https://brand.example/stores?city=leeds', UNIT)).toBe(
      `https://brand.example/stores?city=leeds&${AD_UNIT_PARAM}=${UNIT}`,
    );
    expect(websiteWithAdUnit('http://brand.example', UNIT)).toBe(
      `http://brand.example?${AD_UNIT_PARAM}=${UNIT}`,
    );
    for (const other of ['mailto:shop@brand.example', 'javascript:alert(1)', 'brand.example', '']) {
      expect(websiteWithAdUnit(other, UNIT)).toBe(other);
    }
    expect(websiteWithAdUnit('https://brand.example', undefined)).toBe('https://brand.example');

    fc.assert(
      fc.property(fc.webUrl({ withQueryParameters: true, withFragments: true }), (site) => {
        const handed = new URL(websiteWithAdUnit(site, UNIT));
        expect(handed.searchParams.get(AD_UNIT_PARAM)).toBe(UNIT);
        expect(handed.hash).toBe(new URL(site).hash);
      }),
    );
  });

  it('dials a tracking number', () => {
    expect(trackingPhoneHref('+442071230000')).toBe('tel:+442071230000');
  });
});

describe('a card’s creative', () => {
  it('is its words and its partner’s name, or nothing', () => {
    expect(
      adCardPromotionOf({
        headline: 'Better together',
        body: 'At Leeds',
        cta: 'view',
        coBrand: { businessId: OWNER, name: 'Corner Café' },
      }),
    ).toEqual({
      headline: 'Better together',
      body: 'At Leeds',
      partner: 'Corner Café',
      partnerLogo: null,
    });
    expect(adCardPromotionOf({ headline: 'Solo', body: null, cta: 'shop', coBrand: null })).toEqual(
      { headline: 'Solo', body: null, partner: null, partnerLogo: null },
    );
    expect(adCardPromotionOf(undefined)).toBeUndefined();
  });
});

describe('a co-brand partner’s logo (q998)', () => {
  const LOGO = { url: 'https://cdn.example/logo-thumb.webp', width: 160, height: 160 };

  it('rides the co-brand when there is one, and is read beside the name', () => {
    const coBrand = { businessId: OWNER, name: 'Corner Café', logo: LOGO };
    expect(AdCoBrandSchema.parse(coBrand)).toEqual(coBrand);
    expect(AdCoBrandSchema.parse({ businessId: OWNER, name: 'Corner Café' })).toEqual({
      businessId: OWNER,
      name: 'Corner Café',
    });
    expect(
      adCardPromotionOf({ headline: 'h', body: null, cta: 'view', coBrand })?.partnerLogo,
    ).toEqual(LOGO);
  });

  it('refuses a logo that is not one signed rendition', () => {
    for (const logo of [
      { url: 'not a url', width: 1, height: 1 },
      { ...LOGO, width: 0 },
      { ...LOGO, mediaId: 'x' },
    ]) {
      expect(AdCoBrandSchema.safeParse({ businessId: OWNER, name: 'n', logo }).success).toBe(false);
    }
  });
});
