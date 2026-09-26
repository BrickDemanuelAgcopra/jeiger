import { describe, expect, it } from 'vitest';
import {
  CMS_BODY_SCHEMAS,
  CMS_DOCUMENT_TYPES,
  CMS_VISIBLE_TO_ANYONE,
  cmsBodyLocales,
  cmsMissingLocale,
  type CmsDocumentType,
} from '@jeiger/contracts';

import { cmsStarterBody } from '@/lib/cms-consoles';
import {
  isoToUtcInput,
  moveItem,
  parseCodeList,
  utcInputToIso,
  withLocaleAdded,
  withLocaleRemoved,
} from '@/lib/cms-editing';

/** A starter of each type with something in every localised place. */
function fullBody(type: CmsDocumentType): unknown {
  const body = cmsStarterBody(type, {
    kind: type === 'page' ? 'about' : type === 'home_section' ? 'hero' : undefined,
    locale: 'en',
    title: 'Hello',
    message: 'Hello there',
  }) as Record<string, unknown>;
  if (type === 'home_section') {
    body['items'] = [
      { mediaId: null, href: '/a', locales: { en: { title: 'One', subtitle: null } } },
    ];
  }
  if (type === 'nav_menu') {
    body['items'] = [
      {
        id: 'home',
        parentId: null,
        icon: null,
        href: '/',
        labels: { en: 'Home' },
        visibility: CMS_VISIBLE_TO_ANYONE,
      },
    ];
  }
  return body;
}

/** Write text into every empty string a new language left, so the body can parse. */
function fillBlanks(value: unknown): unknown {
  if (value === '') return 'Text';
  if (Array.isArray(value)) return value.map((entry) => fillBlanks(entry));
  if (typeof value === 'object' && value !== null) {
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [key, fillBlanks(entry)]),
    );
  }
  return value;
}

describe('adding and removing a language', () => {
  it.each(CMS_DOCUMENT_TYPES)(
    'adds %s’s new language everywhere a publish would look, and it parses once written',
    (type) => {
      const added = withLocaleAdded(type, fullBody(type), 'fr');
      expect(cmsMissingLocale(type, added, 'fr')).toEqual([]);
      expect(cmsBodyLocales(type, added)).toContain('fr');
      expect(CMS_BODY_SCHEMAS[type].safeParse(fillBlanks(added)).success).toBe(true);
    },
  );

  it.each(CMS_DOCUMENT_TYPES)(
    'removes %s’s language from every place, leaving the rest',
    (type) => {
      const both = fillBlanks(withLocaleAdded(type, fullBody(type), 'fr'));
      const removed = withLocaleRemoved(type, both, 'fr');
      expect(cmsBodyLocales(type, removed)).toEqual(['en']);
      expect(CMS_BODY_SCHEMAS[type].safeParse(removed).success).toBe(true);
    },
  );

  it('keeps an entry that is already written', () => {
    const body = fullBody('page');
    const again = withLocaleAdded('page', body, 'en') as {
      locales: Record<string, { title: string }>;
    };
    expect(again.locales['en']?.title).toBe('Hello');
  });
});

describe('the editor’s conversions', () => {
  it('moves one row and leaves the others in order', () => {
    expect(moveItem(['a', 'b', 'c'], 0, 2)).toEqual(['b', 'c', 'a']);
    expect(moveItem(['a', 'b', 'c'], 2, 1)).toEqual(['a', 'c', 'b']);
    expect(moveItem(['a', 'b'], 0, 5)).toEqual(['a', 'b']);
  });

  it('shows and reads an instant in UTC, whatever the machine’s zone', () => {
    expect(isoToUtcInput('2026-12-01T09:30:00.000Z')).toBe('2026-12-01T09:30');
    expect(utcInputToIso('2026-12-01T09:30')).toBe('2026-12-01T09:30:00.000Z');
    expect(isoToUtcInput(null)).toBe('');
    expect(utcInputToIso('  ')).toBeNull();
    expect(utcInputToIso('not a date')).toBeNull();
  });

  it('reads a country list as upper-case codes, each once', () => {
    expect(parseCodeList('gb, ie  GB,fr')).toEqual(['GB', 'IE', 'FR']);
    expect(parseCodeList('')).toEqual([]);
  });
});
