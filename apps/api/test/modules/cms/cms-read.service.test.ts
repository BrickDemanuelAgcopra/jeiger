/**
 * The CMS's reads (P90 · `CMS-1`): only live bodies are visible; a menu and an
 * announcement are filtered per viewer, resolving plans and flags only when a
 * rule asks; a locale falls back to the region's default, then the platform's;
 * a legal document's old versions stay readable; `needsAcceptance` follows the
 * newest version marked `requiresAcceptance`.
 */

import { beforeEach, describe, expect, it } from 'vitest';
import type { CmsDocumentType, CmsViewer } from '@jeiger/contracts';

import type { ConfigStore } from '../../../src/modules/config/config-store.service.js';
import { CmsReadService, type CmsViewerSource } from '../../../src/modules/cms/cms-read.service.js';
import type { CmsStore } from '../../../src/modules/cms/cms.store.js';
import {
  announcementBody,
  legalBody,
  menuBody,
  navItem,
  pageBody,
  seoBody,
  visibility,
} from './support/cms-bodies.js';
import { FakeCmsStore, RegionalConfigStore } from './support/cms-fakes.js';

const USER = '0e0e0e0e-0000-4000-8000-0000000000a1';
const PRO = '0f0f0f0f-0000-4000-8000-000000000001';

class ViewerSource implements CmsViewerSource {
  planCalls = 0;
  flagCalls = 0;
  constructor(
    readonly base: CmsViewer,
    private readonly plans: readonly string[] = [],
    private readonly flags: readonly string[] = [],
  ) {}
  async planIds(): Promise<readonly string[]> {
    this.planCalls += 1;
    return this.plans;
  }
  async flagsOn(): Promise<ReadonlySet<string>> {
    this.flagCalls += 1;
    return new Set(this.flags);
  }
}

const anonymous = () => new ViewerSource({ signedIn: false, roles: [] });

describe('CmsReadService', () => {
  let store: FakeCmsStore;
  let config: RegionalConfigStore;
  let read: CmsReadService;

  /** Put a live document straight into the store, at version `version`. */
  async function live(
    type: CmsDocumentType,
    key: string,
    body: unknown,
    version = 1,
  ): Promise<string> {
    const row = await store.insertDraft({ type, key, draftJson: body, updatedBy: USER });
    if (row === undefined) throw new Error('fixture collision');
    // One revision after another, as successive publishes would leave them.
    for (let next = 1; next <= version; next += 1) {
      // oxlint-disable-next-line no-await-in-loop
      await store.insertRevision({
        documentId: row.id,
        version: next,
        bodyJson: body,
        requiresAcceptance: (body as { requiresAcceptance?: boolean }).requiresAcceptance === true,
        publishedAt: new Date(`2026-0${String(next)}-01T00:00:00Z`),
        publishedBy: USER,
      });
    }
    await store.forceLive(row.id, body, version, new Date());
    return row.id;
  }

  beforeEach(() => {
    store = new FakeCmsStore();
    config = new RegionalConfigStore();
    read = new CmsReadService(store as unknown as CmsStore, config as unknown as ConfigStore);
  });

  describe('pages', () => {
    it('reads a live page and never a draft', async () => {
      await live('page', 'about', pageBody());
      await store.insertDraft({
        type: 'page',
        key: 'careers',
        draftJson: pageBody(),
        updatedBy: USER,
      });

      expect((await read.page('about', {})).title).toBe('About JEIGER');
      await expect(read.page('careers', {})).rejects.toMatchObject({ reason: 'not_found' });
      expect((await read.pages(undefined, {})).items.map((item) => item.slug)).toEqual(['about']);
    });

    it('lists one kind', async () => {
      await live('page', 'about', pageBody());
      await live('page', 'first-post', pageBody({ kind: 'blog' }));
      expect((await read.pages('blog', {})).items.map((item) => item.slug)).toEqual(['first-post']);
    });

    it('falls back to the region’s language, then the platform’s', async () => {
      const locales = {
        en: { title: 'Hello', summary: null, blocks: [], seo: { title: null, description: null } },
        es: { title: 'Hola', summary: null, blocks: [], seo: { title: null, description: null } },
      };
      await live('page', 'hello', pageBody({ locales }));
      config.languages.set('MX', 'es');

      expect((await read.page('hello', { locale: 'fr', country: 'MX' })).title).toBe('Hola');
      expect((await read.page('hello', { locale: 'fr', country: 'US' })).title).toBe('Hello');
      expect((await read.page('hello', { locale: 'en', country: 'MX' })).locale).toBe('en');
    });
  });

  describe('legal', () => {
    it('reads the current version and keeps an old one readable, marked superseded', async () => {
      await live('legal', 'terms', legalBody(true), 3);
      const current = await read.legal('terms', {});
      expect(current).toMatchObject({ version: 3, superseded: false, requiresAcceptance: true });
      const old = await read.legalVersion('terms', 1, {});
      expect(old).toMatchObject({ version: 1, superseded: true });
      await expect(read.legalVersion('terms', 4, {})).rejects.toMatchObject({
        reason: 'not_found',
      });
    });

    it('asks an account to accept only after a version that requires it', async () => {
      const id = await live('legal', 'terms', legalBody(true), 1);
      let status = await read.myLegal(USER);
      expect(status.documents.find((document) => document.kind === 'terms')).toMatchObject({
        currentVersion: 1,
        requiredVersion: 1,
        needsAcceptance: true,
      });

      await store.accept(
        { userId: USER, kind: 'terms', version: 1, locale: 'en', platform: 'web' },
        new Date(),
      );
      status = await read.myLegal(USER);
      expect(status.documents.find((document) => document.kind === 'terms')).toMatchObject({
        acceptedVersion: 1,
        needsAcceptance: false,
      });

      // A typo fix publishes without asking anybody again.
      await store.insertRevision({
        documentId: id,
        version: 2,
        bodyJson: legalBody(false, 'Be kind!'),
        requiresAcceptance: false,
        publishedAt: new Date(),
        publishedBy: USER,
      });
      await store.forceLive(id, legalBody(false), 2, new Date());
      status = await read.myLegal(USER);
      expect(status.documents.find((document) => document.kind === 'terms')).toMatchObject({
        currentVersion: 2,
        requiredVersion: 1,
        needsAcceptance: false,
      });
    });

    it('asks nothing about a document that is not published', async () => {
      const status = await read.myLegal(USER);
      expect(status.documents.map((document) => document.kind)).toEqual([
        'terms',
        'privacy',
        'community_guidelines',
        'safety_policy',
      ]);
      expect(status.documents.every((document) => !document.needsAcceptance)).toBe(true);
    });
  });

  describe('navigation', () => {
    it('answers an unpublished menu with no items and no version', async () => {
      expect(await read.navigation('web', anonymous(), {})).toEqual({
        menu: 'web',
        version: null,
        items: [],
      });
    });

    it('filters each item by its rule for this viewer', async () => {
      await live(
        'nav_menu',
        'web',
        menuBody([
          navItem('home'),
          navItem('sign-in', { visibility: visibility({ audience: 'signed_out' }) }),
          navItem('my-groups', { visibility: visibility({ audience: 'signed_in' }) }),
          navItem('organize', { visibility: visibility({ userTypes: ['organizer'] }) }),
          navItem('pro', { visibility: visibility({ planIds: [PRO] }) }),
          navItem('uk-only', { visibility: visibility({ countries: ['GB'] }) }),
          navItem('talk', { visibility: visibility({ flags: ['talk_forum'] }) }),
          navItem('app', { visibility: visibility({ platforms: ['ios', 'android'] }) }),
        ]),
      );

      const ids = async (source: ViewerSource) =>
        (await read.navigation('web', source, {})).items.map((item) => item.id);

      expect(await ids(anonymous())).toEqual(['home', 'sign-in']);
      expect(
        await ids(
          new ViewerSource(
            { signedIn: true, userType: 'organizer', roles: [], country: 'GB', platform: 'web' },
            [PRO],
            ['talk_forum'],
          ),
        ),
      ).toEqual(['home', 'my-groups', 'organize', 'pro', 'uk-only', 'talk']);
      expect(
        await ids(
          new ViewerSource({ signedIn: true, userType: 'consumer', roles: [], platform: 'ios' }),
        ),
      ).toEqual(['home', 'my-groups', 'app']);
    });

    it('asks for plans and flags only when a rule needs them, and plans only for an account', async () => {
      await live('nav_menu', 'footer', menuBody([navItem('about')]));
      const plain = new ViewerSource({ signedIn: true, roles: [] });
      await read.navigation('footer', plain, {});
      expect([plain.planCalls, plain.flagCalls]).toEqual([0, 0]);

      await live(
        'nav_menu',
        'web',
        menuBody([navItem('pro', { visibility: visibility({ planIds: [PRO] }) })]),
      );
      const visitor = anonymous();
      await read.navigation('web', visitor, {});
      expect(visitor.planCalls).toBe(0);
      const member = new ViewerSource({ signedIn: true, roles: [] });
      await read.navigation('web', member, {});
      expect(member.planCalls).toBe(1);
    });

    it('nests a child under its parent and hides it with the parent', async () => {
      await live(
        'nav_menu',
        'web',
        menuBody([
          navItem('help'),
          navItem('faq', { parentId: 'help' }),
          navItem('admin', { visibility: visibility({ roles: ['super_admin'] }) }),
          navItem('audit', { parentId: 'admin' }),
        ]),
      );
      const view = await read.navigation('web', anonymous(), {});
      expect(view.items).toEqual([
        expect.objectContaining({
          id: 'help',
          children: [expect.objectContaining({ id: 'faq', children: [] })],
        }),
      ]);
    });

    it('marks an https link external and leaves a path internal', async () => {
      await live(
        'nav_menu',
        'footer',
        menuBody([
          navItem('instagram', { href: 'https://instagram.com/jeiger' }),
          navItem('about'),
        ]),
      );
      const view = await read.navigation('footer', anonymous(), {});
      expect(view.items.map((item) => [item.id, item.external])).toEqual([
        ['instagram', true],
        ['about', false],
      ]);
    });
  });

  describe('announcements', () => {
    const now = new Date('2026-12-10T12:00:00Z');

    it('shows those whose window covers now and whose rule matches', async () => {
      await live('announcement', 'always', announcementBody());
      await live(
        'announcement',
        'holiday',
        announcementBody({ startsAt: '2026-12-01T00:00:00Z', endsAt: '2026-12-26T00:00:00Z' }),
      );
      await live(
        'announcement',
        'next-year',
        announcementBody({ startsAt: '2027-01-01T00:00:00Z', endsAt: null }),
      );
      await live(
        'announcement',
        'members',
        announcementBody({ visibility: visibility({ audience: 'signed_in' }) }),
      );

      const visitor = await read.announcements(anonymous(), {}, now);
      expect(visitor.items.map((item) => item.key)).toEqual(['always', 'holiday']);
      expect(visitor.items[1]).toMatchObject({
        version: 1,
        dismissible: true,
        endsAt: '2026-12-26T00:00:00Z',
      });

      const member = await read.announcements(
        new ViewerSource({ signedIn: true, roles: [] }),
        {},
        now,
      );
      expect(member.items.map((item) => item.key)).toEqual(['always', 'holiday', 'members']);
    });
  });

  describe('seo', () => {
    it('reads a path’s metadata, and 404s a path with none', async () => {
      await live('seo', '/', seoBody({ noindex: true }));
      expect(await read.seo('/', {})).toMatchObject({ path: '/', noindex: true });
      await expect(read.seo('/search', {})).rejects.toMatchObject({ reason: 'not_found' });
    });
  });
});
