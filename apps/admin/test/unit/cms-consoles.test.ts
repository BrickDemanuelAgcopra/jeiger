import { describe, expect, it } from 'vitest';
import {
  CMS_BODY_SCHEMAS,
  CMS_DOCUMENT_KINDS,
  CMS_DOCUMENT_TYPES,
  CMS_HOME_SECTION_KINDS,
  CMS_KEY_SCHEMAS,
  CMS_NAV_MENUS,
  CMS_PAGE_KINDS,
  LEGAL_DOCUMENT_KINDS,
  PERMISSIONS,
  cmsMissingLocale,
} from '@jeiger/contracts';

import {
  CATALOG_SCREENS,
  CMS_CAMPAIGNS,
  CMS_CONSOLES,
  CMS_EDITING_CONSOLES,
  CMS_LOCALIZATION_PATH,
  CMS_MANAGE,
  CMS_READ,
  MASONRY_RULES_PATH,
  cmsBodyPath,
  cmsConsoleAt,
  cmsConsoleOf,
  cmsErrorsUnder,
  cmsStarterBody,
  cmsValidateBody,
  liveSentence,
  toCmsOutcome,
} from '@/lib/cms-consoles';
import { navNodeAt, navSectionOf } from '@/lib/nav';

/**
 * §40 ▸ CMS and Notifications ▸ Campaigns (P90c · TASK-090c), held to the nav
 * catalogue and the contracts vocabularies in both directions: every §40 CMS
 * child is a console or the Localization page, every page and band kind has
 * exactly one home, and every "new" form's starter is a body the API accepts.
 */

describe('the CMS consoles', () => {
  it('are exactly §40’s CMS children, in its order, each built and asking cms.read', () => {
    const section = navSectionOf('/cms');
    expect(section?.built).toBe(true);
    expect(section?.permission).toBe(CMS_READ);
    const expected = (section?.children ?? []).map((child) => [child.label, child.path] as const);
    const ours = [
      ...CMS_CONSOLES.map((entry) => [entry.label, entry.path] as const),
      ['Localization', CMS_LOCALIZATION_PATH] as const,
    ];
    expect(new Map(ours)).toEqual(new Map(expected));
    for (const child of section?.children ?? []) {
      expect(child.built).toBe(true);
      expect(child.permission).toBe(CMS_READ);
    }
  });

  it('builds Notifications ▸ Campaigns as the in-app announcements console', () => {
    const node = navNodeAt(CMS_CAMPAIGNS.path);
    expect(node?.label).toBe(CMS_CAMPAIGNS.label);
    expect(node?.built).toBe(true);
    expect(CMS_CAMPAIGNS.type).toBe('announcement');
  });

  it('gives every document type a console', () => {
    expect(new Set(CMS_EDITING_CONSOLES.map((entry) => entry.type))).toEqual(
      new Set(CMS_DOCUMENT_TYPES),
    );
  });

  it('splits page and band kinds so each kind has exactly one home', () => {
    for (const kind of CMS_DOCUMENT_KINDS) {
      const homes = CMS_EDITING_CONSOLES.filter((entry) => entry.kinds?.includes(kind) === true);
      expect(homes, kind).toHaveLength(1);
    }
    const bandKinds = CMS_CONSOLES.filter((entry) => entry.type === 'home_section').flatMap(
      (entry) => entry.kinds ?? [],
    );
    expect(bandKinds.toSorted()).toEqual([...CMS_HOME_SECTION_KINDS].toSorted());
    const pageKinds = CMS_CONSOLES.filter((entry) => entry.type === 'page').flatMap(
      (entry) => entry.kinds ?? [],
    );
    expect(pageKinds.toSorted()).toEqual([...CMS_PAGE_KINDS].toSorted());
    // "Featured Content is home_sections" (the task line): the featured_* kinds.
    expect(cmsConsoleAt('/cms/featured-content')?.kinds).toEqual(
      CMS_HOME_SECTION_KINDS.filter((kind) => kind.startsWith('featured_')),
    );
  });

  it('resolves a document to the console that owns it, and a kindless type to its one console', () => {
    expect(cmsConsoleOf('home_section', 'featured_cities')?.label).toBe('Featured Content');
    expect(cmsConsoleOf('home_section', 'hero')?.label).toBe('Homepage');
    expect(cmsConsoleOf('page', 'faq')?.label).toBe('Help/FAQ');
    expect(cmsConsoleOf('page', 'careers')?.label).toBe('Landing Pages');
    expect(cmsConsoleOf('legal', null)?.label).toBe('Legal');
    expect(cmsConsoleOf('announcement', null)?.label).toBe('Campaigns');
    // A band whose stored kind no longer parses has no home rather than a wrong one.
    expect(cmsConsoleOf('home_section', null)).toBeUndefined();
  });

  it('offers only the closed keys the API accepts', () => {
    expect(cmsConsoleAt('/cms/legal')?.fixedKeys).toEqual(LEGAL_DOCUMENT_KINDS);
    expect(cmsConsoleAt('/cms/navigation')?.fixedKeys).toEqual(CMS_NAV_MENUS);
    for (const entry of CMS_EDITING_CONSOLES) {
      for (const key of entry.fixedKeys ?? []) {
        expect(CMS_KEY_SCHEMAS[entry.type].safeParse(key).success, `${entry.type} ${key}`).toBe(
          true,
        );
      }
    }
  });

  it('starts every new document with a body the API accepts and a publish would take', () => {
    for (const entry of CMS_EDITING_CONSOLES) {
      for (const kind of entry.kinds ?? [undefined]) {
        const body = cmsStarterBody(entry.type, {
          kind,
          locale: 'en',
          title: 'A title',
          message: 'A message',
        });
        const parsed = CMS_BODY_SCHEMAS[entry.type].safeParse(body);
        expect(parsed.success, `${entry.label} ${String(kind)}`).toBe(true);
        expect(cmsMissingLocale(entry.type, body, 'en')).toEqual([]);
        expect(cmsValidateBody(entry.type, body).ok).toBe(true);
      }
    }
  });

  it('names permissions that exist, one read and one write', () => {
    const keys = new Map(PERMISSIONS.map((entry) => [entry.key, entry]));
    expect(keys.get(CMS_READ)?.mutating).toBe(false);
    expect(keys.get(CMS_MANAGE)?.mutating).toBe(true);
  });

  it('links to screens that exist', () => {
    expect(navNodeAt(MASONRY_RULES_PATH)?.built).toBe(true);
    for (const screen of CATALOG_SCREENS)
      expect(navNodeAt(screen.path)?.built, screen.path).toBe(true);
  });
});

describe('the CMS field paths', () => {
  it('reduces a save’s draft.<path> and a publish’s bare path to the same body path', () => {
    expect(cmsBodyPath('draft.items.2.labels')).toBe('items.2.labels');
    expect(cmsBodyPath('items.2.labels')).toBe('items.2.labels');
    expect(cmsBodyPath('draft')).toBe('');
    expect(cmsBodyPath('key')).toBe('key');
    // A field merely beginning with the letters is not the prefix.
    expect(cmsBodyPath('drafted')).toBe('drafted');
  });

  it('gives a row every error at or under its path, and no sibling’s', () => {
    const errors = [
      { path: 'items.1', code: 'x', message: 'a' },
      { path: 'items.1.href', code: 'x', message: 'b' },
      { path: 'items.10.href', code: 'x', message: 'c' },
      { path: 'items.2.labels.en', code: 'x', message: 'd' },
    ];
    expect(cmsErrorsUnder(errors, 'items.1').map((error) => error.message)).toEqual(['a', 'b']);
    expect(cmsErrorsUnder(errors, '')).toHaveLength(4);
  });

  it('never calls a document with revisions "never published"', () => {
    const revision = {
      version: 2,
      requiresAcceptance: false,
      publishedAt: '2026-09-25T00:00:00.000Z',
      publishedBy: null,
    };
    expect(
      liveSentence({
        status: 'draft',
        publishedVersion: null,
        hasUnpublishedChanges: true,
        revisions: [],
      }),
    ).toBe('Never published.');
    // Taking a document down clears its live columns, not its history.
    expect(
      liveSentence({
        status: 'unpublished',
        publishedVersion: null,
        hasUnpublishedChanges: true,
        revisions: [revision],
      }),
    ).toContain('Version 2 was the last published');
    expect(
      liveSentence({
        status: 'published',
        publishedVersion: 2,
        hasUnpublishedChanges: false,
        revisions: [revision],
      }),
    ).toBe('Live: version 2, same as the draft.');
  });

  it('reads back only the outcomes it wrote', () => {
    expect(toCmsOutcome('published')).toBe('published');
    expect(toCmsOutcome('pwned')).toBeUndefined();
    expect(toCmsOutcome(['published'])).toBeUndefined();
  });
});
