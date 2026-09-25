/**
 * The CMS's presentation rules (`lib/cms-view.ts`, P90b · `CMS-1`).
 */

import { describe, expect, it } from 'vitest';
import { CMS_HOME_SECTION_KINDS, LEGAL_DOCUMENT_KINDS } from '@jeiger/contracts';

import {
  announcementDismissKey,
  cmsBandLayout,
  isSafeCmsPath,
  keyedByContent,
  legalDocumentsToAccept,
  legalKindOf,
  legalPath,
  legalVersionOf,
  legalVersionPath,
} from '@/lib/cms-view';
import { isPublicPath } from '@/lib/routes';

describe('cmsBandLayout', () => {
  it.each(CMS_HOME_SECTION_KINDS)('draws %s with a layout', (kind) => {
    expect(['hero', 'heading', 'banner', 'quotes', 'cards', 'section']).toContain(
      cmsBandLayout(kind),
    );
  });

  it('draws every "featured …" kind as cards and testimonials as quotations', () => {
    for (const kind of CMS_HOME_SECTION_KINDS.filter((k) => k.startsWith('featured_'))) {
      expect(cmsBandLayout(kind)).toBe('cards');
    }
    expect(cmsBandLayout('testimonials')).toBe('quotes');
  });
});

describe('legal routes', () => {
  it.each(LEGAL_DOCUMENT_KINDS)('%s round-trips through its path, which is public', (kind) => {
    const path = legalPath(kind);
    expect(legalKindOf(path.split('/')[2] ?? '')).toBe(kind);
    expect(isPublicPath(path)).toBe(true);
    expect(isPublicPath(legalVersionPath(kind, 3))).toBe(true);
  });

  it('refuses a kind that is not one', () => {
    expect(legalKindOf('cookies')).toBeNull();
  });

  it.each([
    ['1', 1],
    ['42', 42],
    ['0', null],
    ['01', null],
    ['-1', null],
    ['1.5', null],
    ['1e3', null],
    ['9999999999', null],
  ] as const)('reads version %s as %s', (segment, expected) => {
    expect(legalVersionOf(segment)).toBe(expected);
  });

  it('keeps CMS pages public and account pages private', () => {
    expect(isPublicPath('/p/about')).toBe(true);
    expect(isPublicPath('/profile')).toBe(false);
    expect(isPublicPath('/legalese')).toBe(false);
  });
});

describe('isSafeCmsPath', () => {
  it.each([
    ['/p/about', true],
    ['/search?q=x', true],
    ['//evil.example', false],
    ['/\\evil.example', false],
    ['https://evil.example', false],
    ['javascript:alert(1)', false],
    [null, false],
  ] as const)('%s → %s', (href, expected) => {
    expect(isSafeCmsPath(href)).toBe(expected);
  });
});

describe('announcementDismissKey', () => {
  it('changes with the version, so an edited announcement shows again', () => {
    expect(announcementDismissKey('sale', 1)).not.toBe(announcementDismissKey('sale', 2));
    expect(announcementDismissKey('sale', 1)).not.toBe(announcementDismissKey('sales', 1));
  });
});

describe('legalDocumentsToAccept', () => {
  const row = (
    kind: (typeof LEGAL_DOCUMENT_KINDS)[number],
    needsAcceptance: boolean,
    currentVersion: number | null,
  ) => ({
    kind,
    currentVersion,
    requiredVersion: currentVersion,
    acceptedVersion: null,
    acceptedAt: null,
    needsAcceptance,
  });

  it('asks for exactly the documents that need it and can be accepted', () => {
    expect(
      legalDocumentsToAccept({
        documents: [
          row('terms', true, 3),
          row('privacy', false, 2),
          row('safety_policy', true, null),
        ],
      }),
    ).toEqual([{ kind: 'terms', version: 3 }]);
  });

  it('asks nothing without a status', () => {
    expect(legalDocumentsToAccept(null)).toEqual([]);
  });
});

describe('keyedByContent', () => {
  it('keeps two identical entries two, with stable keys', () => {
    const keys = keyedByContent(['a', 'b', 'a'], (value) => value).map((entry) => entry.key);
    expect(new Set(keys).size).toBe(3);
    expect(keyedByContent(['a', 'b', 'a'], (value) => value).map((entry) => entry.key)).toEqual(
      keys,
    );
  });
});
