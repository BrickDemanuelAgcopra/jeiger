/**
 * The CMS's pure rules (P90 · `CMS-1`; ADR-116): the visibility rule swept
 * against a naive reference, the one-level locale fallback, the schedule,
 * legal re-acceptance, the cache tags both ends share, the body schemas'
 * refusals, and the revalidation signature both ways.
 */

import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  CMS_BODY_SCHEMAS,
  CMS_CACHE_TAG_PREFIX,
  CMS_DOCUMENT_TYPES,
  CMS_VISIBLE_TO_ANYONE,
  CmsAnnouncementBodySchema,
  CmsBlockSchema,
  CmsHomeSectionBodySchema,
  CmsLinkSchema,
  CmsNavMenuBodySchema,
  CmsPathSchema,
  CmsRevalidationRequestSchema,
  CmsVisibilitySchema,
  FeedSectionSchema,
  cmsBodyLocales,
  cmsCacheTagsFor,
  cmsLinkIsExternal,
  cmsLocalized,
  cmsMissingLocale,
  cmsScheduledNow,
  cmsVisibilityNeeds,
  cmsVisibleTo,
  legalNeedsAcceptance,
  type CmsViewer,
  type CmsVisibility,
} from '../src/index.js';
import { signCmsRevalidation, verifyCmsRevalidation } from '../src/cms-crypto.js';

const PLAN_A = '0a0a0a0a-0000-4000-8000-000000000001';
const PLAN_B = '0a0a0a0a-0000-4000-8000-000000000002';

const rule = (patch: Partial<CmsVisibility>): CmsVisibility => ({
  ...CMS_VISIBLE_TO_ANYONE,
  ...patch,
});

/**
 * The rule written out the long way, one dimension at a time with no shared
 * helper — what `cmsVisibleTo` is swept against.
 */
function reference(visibility: CmsVisibility, viewer: CmsViewer): boolean {
  const checks: boolean[] = [];
  if (visibility.audience === 'signed_in') checks.push(viewer.signedIn);
  if (visibility.audience === 'signed_out') checks.push(!viewer.signedIn);
  if (visibility.userTypes.length > 0) {
    checks.push(viewer.userType !== undefined && visibility.userTypes.includes(viewer.userType));
  }
  if (visibility.roles.length > 0) {
    let any = false;
    for (const role of visibility.roles) if (viewer.roles.includes(role)) any = true;
    checks.push(any);
  }
  if (visibility.planIds.length > 0) {
    let any = false;
    for (const id of visibility.planIds) if (viewer.planIds?.includes(id) === true) any = true;
    checks.push(any);
  }
  if (visibility.countries.length > 0) {
    checks.push(viewer.country !== undefined && visibility.countries.includes(viewer.country));
  }
  if (visibility.flags.length > 0) {
    let all = viewer.flagsOn !== undefined;
    for (const flag of visibility.flags) if (viewer.flagsOn?.has(flag) !== true) all = false;
    checks.push(all);
  }
  if (visibility.platforms.length > 0) {
    checks.push(viewer.platform !== undefined && visibility.platforms.includes(viewer.platform));
  }
  return checks.every(Boolean);
}

const ROLES = ['group.primary_organizer', 'group.co_organizer', 'super_admin'] as const;
const FLAGS = ['talk_forum', 'snooze_mode', 'masonry_home_v2'] as const;
const COUNTRIES = ['US', 'GB', 'CA'] as const;
const PLATFORMS = ['web', 'ios', 'android'] as const;
const USER_TYPES = ['consumer', 'business', 'organizer'] as const;

const subset = <T>(values: readonly T[]) => fc.subarray([...values]);
const maybe = <T>(arbitrary: fc.Arbitrary<T>) => fc.option(arbitrary, { nil: undefined });

const visibilityArb: fc.Arbitrary<CmsVisibility> = fc
  .record({
    audience: fc.constantFrom('anyone', 'signed_in', 'signed_out'),
    userTypes: subset(USER_TYPES),
    roles: subset(ROLES),
    planIds: subset([PLAN_A, PLAN_B]),
    countries: subset(COUNTRIES),
    flags: subset(FLAGS),
    platforms: subset(PLATFORMS),
  })
  .map((value) => value as unknown as CmsVisibility);

const viewerArb: fc.Arbitrary<CmsViewer> = fc.record({
  signedIn: fc.boolean(),
  userType: maybe(fc.constantFrom(...USER_TYPES)),
  roles: subset(ROLES),
  planIds: maybe(subset([PLAN_A, PLAN_B])),
  country: maybe(fc.constantFrom(...COUNTRIES)),
  flagsOn: maybe(subset(FLAGS).map((flags) => new Set<string>(flags))),
  platform: maybe(fc.constantFrom(...PLATFORMS)),
});

describe('cmsVisibleTo', () => {
  it('agrees with the rule written out the long way, for every rule and viewer', () => {
    fc.assert(
      fc.property(visibilityArb, viewerArb, (visibility, viewer) => {
        expect(cmsVisibleTo(visibility, viewer)).toBe(reference(visibility, viewer));
      }),
      { numRuns: 5_000 },
    );
  });

  it('shows an unconstrained item to everybody', () => {
    fc.assert(
      fc.property(viewerArb, (viewer) => {
        expect(cmsVisibleTo(CMS_VISIBLE_TO_ANYONE, viewer)).toBe(true);
      }),
    );
  });

  it('does not match a dimension the viewer cannot answer', () => {
    const anonymous: CmsViewer = { signedIn: false, roles: [] };
    expect(cmsVisibleTo(rule({ countries: ['US'] }), anonymous)).toBe(false);
    expect(cmsVisibleTo(rule({ planIds: [PLAN_A] }), { ...anonymous, signedIn: true })).toBe(false);
    expect(cmsVisibleTo(rule({ flags: ['talk_forum'] }), anonymous)).toBe(false);
    expect(cmsVisibleTo(rule({ platforms: ['ios'] }), anonymous)).toBe(false);
  });

  it('is OR within a list and AND across lists; flags are all required', () => {
    const viewer: CmsViewer = {
      signedIn: true,
      userType: 'organizer',
      roles: ['group.co_organizer'],
      planIds: [PLAN_B],
      country: 'GB',
      flagsOn: new Set(['talk_forum']),
      platform: 'web',
    };
    expect(
      cmsVisibleTo(rule({ roles: ['group.primary_organizer', 'group.co_organizer'] }), viewer),
    ).toBe(true);
    expect(cmsVisibleTo(rule({ countries: ['US', 'GB'], planIds: [PLAN_A] }), viewer)).toBe(false);
    expect(cmsVisibleTo(rule({ flags: ['talk_forum', 'snooze_mode'] }), viewer)).toBe(false);
    expect(cmsVisibleTo(rule({ audience: 'signed_out' }), viewer)).toBe(false);
  });

  it('asks for plans and flags only when some rule constrains them', () => {
    expect(cmsVisibilityNeeds([CMS_VISIBLE_TO_ANYONE])).toEqual({ plans: false, flags: false });
    expect(
      cmsVisibilityNeeds([
        CMS_VISIBLE_TO_ANYONE,
        rule({ planIds: [PLAN_A] }),
        rule({ flags: ['talk_forum'] }),
      ]),
    ).toEqual({ plans: true, flags: true });
  });
});

describe('CmsVisibilitySchema', () => {
  it('refuses a signed-out rule that also asks for something only an account has', () => {
    expect(
      CmsVisibilitySchema.safeParse(rule({ audience: 'signed_out', planIds: [PLAN_A] })).success,
    ).toBe(false);
    expect(
      CmsVisibilitySchema.safeParse(rule({ audience: 'signed_out', countries: ['US'] })).success,
    ).toBe(true);
  });

  it('refuses a role, a flag or a country that is not in its catalogue, and repeats', () => {
    expect(CmsVisibilitySchema.safeParse(rule({ roles: ['pro_member' as never] })).success).toBe(
      false,
    );
    expect(CmsVisibilitySchema.safeParse(rule({ flags: ['no_such_flag' as never] })).success).toBe(
      false,
    );
    expect(CmsVisibilitySchema.safeParse(rule({ countries: ['usa'] })).success).toBe(false);
    expect(CmsVisibilitySchema.safeParse(rule({ countries: ['US', 'US'] })).success).toBe(false);
  });
});

describe('links and paths', () => {
  it.each(['/about', '/help/billing?tab=2#refunds', '/biz/cafe-luna'])(
    'accepts the path %s',
    (value) => {
      expect(CmsPathSchema.safeParse(value).success).toBe(true);
      expect(cmsLinkIsExternal(value)).toBe(false);
    },
  );

  it.each([
    '//evil.example',
    'https://evil.example',
    '/../admin',
    'javascript:alert(1)',
    '/a b',
    '/back\\slash',
  ])('refuses %s as a path', (value) => {
    expect(CmsPathSchema.safeParse(value).success).toBe(false);
  });

  it('allows an https link where a link may leave the site, and nothing weaker', () => {
    expect(CmsLinkSchema.safeParse('https://instagram.com/jeiger').success).toBe(true);
    expect(cmsLinkIsExternal('https://instagram.com/jeiger')).toBe(true);
    for (const bad of [
      'http://instagram.com',
      'javascript:alert(1)',
      'data:text/html,x',
      'ftp://x.example',
    ]) {
      expect(CmsLinkSchema.safeParse(bad).success).toBe(false);
    }
  });
});

describe('blocks', () => {
  it('has no field that could carry HTML to a surface as markup', () => {
    // A block is text by construction: there is no `html` block and a
    // paragraph's text is a string a surface renders as a text node.
    expect(CmsBlockSchema.safeParse({ type: 'html', html: '<script>' }).success).toBe(false);
    expect(
      CmsBlockSchema.safeParse({ type: 'paragraph', text: 'plain', html: '<b>x</b>' }).success,
    ).toBe(false);
  });

  it('makes an editor decide an image’s alt text, empty for a decorative one', () => {
    const image = { type: 'image', mediaId: PLAN_A, caption: null };
    expect(CmsBlockSchema.safeParse(image).success).toBe(false);
    expect(CmsBlockSchema.safeParse({ ...image, alt: '' }).success).toBe(true);
  });
});

const navItem = (id: string, parentId: string | null) => ({
  id,
  parentId,
  icon: null,
  href: '/x',
  labels: { en: id },
  visibility: CMS_VISIBLE_TO_ANYONE,
});

describe('bodies', () => {
  const heading = { en: { title: 'Summer', subtitle: null } };

  it('refuses a band with an off-site link, or an end before its start', () => {
    const band = {
      kind: 'banner',
      region: 'global',
      afterPosition: 0,
      startsAt: '2026-06-01T00:00:00.000Z',
      endsAt: '2026-09-01T00:00:00.000Z',
      locales: heading,
      mediaId: null,
      href: '/summer',
      items: [],
    };
    expect(CmsHomeSectionBodySchema.safeParse(band).success).toBe(true);
    expect(CmsHomeSectionBodySchema.safeParse({ ...band, href: 'https://x.example' }).success).toBe(
      false,
    );
    expect(
      CmsHomeSectionBodySchema.safeParse({ ...band, endsAt: '2026-05-01T00:00:00.000Z' }).success,
    ).toBe(false);
    expect(CmsHomeSectionBodySchema.safeParse({ ...band, locales: {} }).success).toBe(false);
  });

  it('refuses a menu whose item ids repeat or whose parent is not a top-level item', () => {
    expect(
      CmsNavMenuBodySchema.safeParse({ items: [navItem('a', null), navItem('b', 'a')] }).success,
    ).toBe(true);
    expect(
      CmsNavMenuBodySchema.safeParse({ items: [navItem('a', null), navItem('a', null)] }).success,
    ).toBe(false);
    expect(
      CmsNavMenuBodySchema.safeParse({
        items: [navItem('a', null), navItem('b', 'a'), navItem('c', 'b')],
      }).success,
    ).toBe(false);
    expect(CmsNavMenuBodySchema.safeParse({ items: [navItem('b', 'missing')] }).success).toBe(
      false,
    );
  });

  it('reports every place a body lacks the default language', () => {
    const menu = {
      items: [
        {
          id: 'a',
          parentId: null,
          icon: null,
          href: '/a',
          labels: { en: 'A' },
          visibility: CMS_VISIBLE_TO_ANYONE,
        },
        {
          id: 'b',
          parentId: null,
          icon: null,
          href: '/b',
          labels: { es: 'B' },
          visibility: CMS_VISIBLE_TO_ANYONE,
        },
      ],
    };
    expect(cmsMissingLocale('nav_menu', menu, 'en')).toEqual([['items', 1, 'labels']]);
    expect(cmsBodyLocales('nav_menu', menu)).toEqual(['en', 'es']);
    expect(cmsMissingLocale('seo', { locales: { en: {} } }, 'en')).toEqual([]);
    expect(cmsMissingLocale('seo', { locales: { de: {} } }, 'en')).toEqual([['locales']]);
  });

  it('has a body schema for every type', () => {
    expect(Object.keys(CMS_BODY_SCHEMAS).toSorted()).toEqual([...CMS_DOCUMENT_TYPES].toSorted());
  });

  it('keeps an announcement’s visibility rule inside the body', () => {
    const announcement = {
      tone: 'promotion',
      startsAt: null,
      endsAt: null,
      locales: { en: { title: 'Hi', body: 'Welcome', ctaLabel: null } },
      href: null,
      dismissible: true,
      visibility: rule({ audience: 'signed_in' }),
    };
    expect(CmsAnnouncementBodySchema.safeParse(announcement).success).toBe(true);
  });
});

describe('cmsLocalized', () => {
  const entries = { en: 'Hello', 'pt-BR': 'Olá' };

  it('serves the requested locale, then the fallback once, then nothing', () => {
    expect(cmsLocalized(entries, 'pt-BR', 'en')).toEqual({ locale: 'pt-BR', value: 'Olá' });
    expect(cmsLocalized(entries, 'pt', 'en')).toEqual({ locale: 'en', value: 'Hello' });
    expect(cmsLocalized(entries, undefined, 'en')).toEqual({ locale: 'en', value: 'Hello' });
    expect(cmsLocalized({ de: 'Hallo' }, 'fr', 'en')).toBeNull();
  });

  it('never reads an inherited property as a locale', () => {
    expect(cmsLocalized({}, 'constructor', 'toString')).toBeNull();
  });
});

describe('cmsScheduledNow', () => {
  const window = { startsAt: '2026-12-01T00:00:00.000Z', endsAt: '2026-12-26T00:00:00.000Z' };

  it('is start-inclusive and end-exclusive, and open where null', () => {
    expect(cmsScheduledNow(window, new Date('2026-11-30T23:59:59.999Z'))).toBe(false);
    expect(cmsScheduledNow(window, new Date('2026-12-01T00:00:00.000Z'))).toBe(true);
    expect(cmsScheduledNow(window, new Date('2026-12-26T00:00:00.000Z'))).toBe(false);
    expect(cmsScheduledNow({ startsAt: null, endsAt: null }, new Date(0))).toBe(true);
  });
});

describe('legalNeedsAcceptance', () => {
  it('asks when nothing at or after the required version was accepted', () => {
    expect(legalNeedsAcceptance(null, [])).toBe(false);
    expect(legalNeedsAcceptance(3, [])).toBe(true);
    expect(legalNeedsAcceptance(3, [1, 2])).toBe(true);
    expect(legalNeedsAcceptance(3, [3])).toBe(false);
    expect(legalNeedsAcceptance(3, [1, 4])).toBe(false);
  });
});

describe('cache tags', () => {
  it('gives every type at least one tag, every tag the prefix, and the wire accepts them', () => {
    for (const type of CMS_DOCUMENT_TYPES) {
      const tags = cmsCacheTagsFor(type, type === 'seo' ? '/' : 'about');
      expect(tags.length).toBeGreaterThan(0);
      for (const tag of tags) expect(tag.startsWith(CMS_CACHE_TAG_PREFIX)).toBe(true);
      expect(CmsRevalidationRequestSchema.safeParse({ tags }).success).toBe(true);
    }
  });

  it('invalidates a page and the page lists, and one menu only', () => {
    expect(cmsCacheTagsFor('page', 'about')).toEqual(['cms:page:about', 'cms:pages']);
    expect(cmsCacheTagsFor('nav_menu', 'footer')).toEqual(['cms:nav:footer']);
  });

  it('refuses a tag that is not a CMS tag', () => {
    expect(CmsRevalidationRequestSchema.safeParse({ tags: ['public-flags'] }).success).toBe(false);
    expect(CmsRevalidationRequestSchema.safeParse({ tags: [] }).success).toBe(false);
  });
});

describe('the revalidation signature', () => {
  const secret = 'a-test-secret-of-some-length';
  const body = JSON.stringify({ tags: ['cms:home'] });
  const now = new Date('2026-09-25T12:00:00.000Z');

  it('verifies what it signed, within the tolerance', () => {
    const header = signCmsRevalidation(secret, body, now);
    expect(header).toMatch(/^t=\d+,v1=[0-9a-f]{64}$/u);
    expect(verifyCmsRevalidation(secret, body, header, now)).toBe(true);
    expect(verifyCmsRevalidation(secret, body, header, new Date(now.getTime() + 299_000))).toBe(
      true,
    );
  });

  it('refuses another body, another secret, an old signature and malformed headers', () => {
    const header = signCmsRevalidation(secret, body, now);
    expect(verifyCmsRevalidation(secret, `${body} `, header, now)).toBe(false);
    expect(verifyCmsRevalidation('another-secret', body, header, now)).toBe(false);
    expect(verifyCmsRevalidation(secret, body, header, new Date(now.getTime() + 301_000))).toBe(
      false,
    );
    expect(verifyCmsRevalidation('', body, header, now)).toBe(false);
    for (const bad of [null, undefined, '', 't=abc,v1=00', 'v1=' + '0'.repeat(64), 't=1']) {
      expect(verifyCmsRevalidation(secret, body, bad, now)).toBe(false);
    }
  });
});

describe('FeedSectionSchema', () => {
  it('carries the band’s kind and its items', () => {
    const section = {
      key: 'summer',
      kind: 'featured_businesses',
      title: 'Summer',
      subtitle: null,
      imageUrl: null,
      href: '/summer',
      afterPosition: 6,
      items: [{ title: 'Café Luna', subtitle: null, imageUrl: null, href: '/biz/cafe-luna' }],
    };
    expect(FeedSectionSchema.safeParse(section).success).toBe(true);
    expect(FeedSectionSchema.safeParse({ ...section, kind: 'carousel' }).success).toBe(false);
  });
});
