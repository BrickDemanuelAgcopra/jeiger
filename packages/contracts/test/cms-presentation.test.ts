/**
 * The CMS and ad-slot drawing rules the web and the phone both apply
 * (`cms-presentation.ts`, moved from `apps/web/src/lib/cms-view.ts` by
 * TASK-094h before the phone wrote a second copy).
 */

import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  CMS_HOME_SECTION_KINDS,
  CmsSlugSchema,
  adSlotOutcome,
  adUnitImage,
  announcementDismissKey,
  cmsBandLayout,
  isSafeCmsPath,
  legalDocumentsToAccept,
  legalKindOf,
  legalVersionOf,
  type AdServeResponse,
  type AdUnit,
} from '../src/index.js';

const UNIT: AdUnit = {
  impressionId: 'AbCdEfGhIjKlMnOpQrStUv',
  sponsored: true,
  placement: 'event_page',
  campaignId: '9a000000-0000-4000-8000-000000000001',
  owner: { type: 'business', id: '9a000000-0000-4000-8000-000000000002' },
  subject: { type: 'product', id: '9a000000-0000-4000-8000-000000000003' },
  headline: 'Pastries',
  body: null,
  cta: 'shop',
  image: null,
  destination: '/products/9a000000-0000-4000-8000-000000000003',
};

const variantOf = (width: number) => ({
  url: `https://cdn.example/${String(width)}.webp`,
  width,
  height: width,
});

const legalRow = (kind: 'terms' | 'privacy', needs: boolean, current: number | null) => ({
  kind,
  currentVersion: current,
  requiredVersion: current,
  acceptedVersion: null,
  acceptedAt: null,
  needsAcceptance: needs,
});

describe('adSlotOutcome', () => {
  const slot = (overrides: Partial<AdServeResponse>): AdServeResponse => ({
    units: [UNIT],
    adFree: false,
    upgradePrompt: null,
    ...overrides,
  });

  it('decides ad-free first, then nothing, then units with the prompt', () => {
    expect(adSlotOutcome(slot({ adFree: true })).kind).toBe('ad-free');
    // A response that somehow carried units beside adFree still draws none.
    expect(adSlotOutcome(slot({ adFree: true, units: [UNIT] })).kind).toBe('ad-free');
    expect(adSlotOutcome(slot({ units: [] })).kind).toBe('nothing');
    const prompt = { promptId: 'ZyXwVuTsRqPoNmLkJiHgFe', expiresAt: '2026-09-28T00:00:00Z' };
    expect(adSlotOutcome(slot({ upgradePrompt: prompt }))).toEqual({
      kind: 'units',
      units: [UNIT],
      upgradePrompt: prompt,
    });
  });

  it('picks the first rung at least 320 px wide, or the widest', () => {
    const withImage = (widths: number[]) =>
      ({ ...UNIT, image: { aspect: 1, variants: widths.map(variantOf) } }) as unknown as AdUnit;
    expect(adUnitImage(withImage([160, 320, 640]))?.width).toBe(320);
    expect(adUnitImage(withImage([120, 200]))?.width).toBe(200);
    expect(adUnitImage(UNIT)).toBeUndefined();
  });
});

describe('CMS drawing rules', () => {
  it('gives every home-section kind a layout', () => {
    for (const kind of CMS_HOME_SECTION_KINDS) {
      expect(['hero', 'heading', 'banner', 'quotes', 'cards', 'section']).toContain(
        cmsBandLayout(kind),
      );
    }
  });

  it('follows only same-origin paths', () => {
    expect(isSafeCmsPath('/p/help')).toBe(true);
    for (const unsafe of [null, '', 'p/help', '//evil.example', '/\\evil', 'https://x.example']) {
      expect(isSafeCmsPath(unsafe)).toBe(false);
    }
  });

  it('keys a dismissal as a valid keychain key for every slug (the phone keeps it there)', () => {
    const slug = fc
      .array(fc.stringMatching(/^[a-z0-9]{1,8}$/u), { minLength: 1, maxLength: 4 })
      .map((words) => words.join('-'))
      .filter((value) => CmsSlugSchema.safeParse(value).success);
    fc.assert(
      fc.property(slug, fc.integer({ min: 1, max: 1_000_000 }), (key, version) => {
        const stored = announcementDismissKey(key, version);
        expect(stored).toMatch(/^[A-Za-z0-9._-]+$/u);
        expect(stored).not.toBe(announcementDismissKey(key, version + 1));
      }),
    );
  });

  it('asks only about a document that needs accepting and has a current version', () => {
    expect(legalDocumentsToAccept(null)).toEqual([]);
    expect(
      legalDocumentsToAccept({
        documents: [
          legalRow('terms', true, 3),
          legalRow('privacy', false, 1),
          legalRow('privacy', true, null),
        ],
      }),
    ).toEqual([{ kind: 'terms', version: 3 }]);
  });

  it('reads route segments strictly', () => {
    expect(legalKindOf('terms')).toBe('terms');
    expect(legalKindOf('cookies')).toBeNull();
    expect(legalVersionOf('12')).toBe(12);
    for (const bad of ['0', '01', '1.5', '-1', 'x', '']) expect(legalVersionOf(bad)).toBeNull();
  });
});
