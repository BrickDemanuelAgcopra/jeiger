// @vitest-environment node
/**
 * The CMS reads (`lib/server/cms.ts`, P90b · `CMS-1`).
 *
 * What is pinned here is the line between the two kinds of read:
 *
 * - every **cached** read tags itself with the tag the API pushes for that
 *   document (`cmsCacheTagsFor`) — a read tagged differently is a publish that
 *   never reaches it — and never carries a session;
 * - the **per-viewer** reads (a signed-in menu, announcements, `/me/legal`)
 *   tag nothing and carry the session and the edge headers.
 *
 * And the fallbacks: a menu that was never published, or could not be read,
 * is `null` (draw the built-in one); a 404 is `null`; any other failure of a
 * page read throws, so nothing is cached for it.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { cmsCacheTagsFor } from '@jeiger/contracts';

const state = vi.hoisted(() => ({
  tags: [] as string[],
  lifetimes: [] as string[],
  token: undefined as string | undefined,
  inbound: new Map<string, string>(),
  calls: [] as { path: string; token: string | undefined; geo: unknown }[],
  answer: (_path: string): { status: number; body: unknown } => ({ status: 200, body: {} }),
}));

vi.mock('next/cache', () => ({
  cacheTag: (...tags: string[]) => {
    state.tags.push(...tags);
  },
  cacheLife: (profile: string) => {
    state.lifetimes.push(profile);
  },
}));
vi.mock('next/headers', () => ({
  headers: async () => ({ get: (name: string) => state.inbound.get(name) ?? null }),
}));
vi.mock('next-intl/server', () => ({ getLocale: async () => 'es' }));
vi.mock('@/lib/server/session', () => ({ accessToken: async () => state.token }));
vi.mock('@/lib/server/api-client', async () => {
  const actual =
    await vi.importActual<typeof import('@/lib/server/api-client')>('@/lib/server/api-client');
  return {
    ...actual,
    // `apiFetch` itself: the module calls its own `rawApiFetch`, which a mock
    // of the export would not reach. Failures are the real `ApiError`.
    apiFetch: async (request: {
      path: string;
      accessToken?: string;
      forward?: { geo?: unknown };
    }) => {
      state.calls.push({
        path: request.path,
        token: request.accessToken,
        geo: request.forward?.geo,
      });
      const { status, body } = state.answer(request.path);
      if (status >= 400) {
        throw new actual.ApiError(status, {
          code: 'internal_error',
          message: '',
          fieldErrors: [],
        });
      }
      return body;
    },
  };
});

const cms = await import('@/lib/server/cms');

const NOW = '2026-09-25T12:00:00.000Z';
const PAGE = {
  slug: 'about',
  kind: 'about',
  locale: 'es',
  title: 'Sobre nosotros',
  summary: null,
  blocks: [{ type: 'paragraph', text: 'Hola' }],
  seo: { title: null, description: null },
  ogMediaId: null,
  noindex: false,
  version: 3,
  publishedAt: NOW,
};
const LEGAL = {
  kind: 'terms',
  version: 2,
  requiresAcceptance: true,
  locale: 'es',
  title: 'Condiciones',
  blocks: [],
  seo: { title: null, description: null },
  changeSummary: null,
  publishedAt: NOW,
  superseded: false,
};
const MENU = (version: number | null) => ({
  menu: 'web',
  version,
  items:
    version === null
      ? []
      : [
          {
            id: 'help',
            label: 'Ayuda',
            href: '/p/help',
            external: false,
            icon: null,
            children: [],
          },
        ],
});
const notFound = { status: 404, body: { code: 'not_found', message: 'nope', fieldErrors: [] } };

beforeEach(() => {
  state.tags.length = 0;
  state.lifetimes.length = 0;
  state.calls.length = 0;
  state.token = undefined;
  state.inbound = new Map();
  state.answer = () => ({ status: 200, body: {} });
});

describe('cached reads carry the tag the API pushes, and no session', () => {
  it('a page', async () => {
    state.token = 'signed-in-token';
    state.answer = () => ({ status: 200, body: PAGE });
    expect(await cms.cmsPage('about', 'es')).toEqual(PAGE);
    expect(state.tags).toEqual(
      expect.arrayContaining(cmsCacheTagsFor('page', 'about').slice(0, 1)),
    );
    expect(state.calls).toEqual([
      { path: '/cms/pages/about?locale=es', token: undefined, geo: undefined },
    ]);
  });

  it('a legal document and any of its versions', async () => {
    state.answer = () => ({ status: 200, body: LEGAL });
    await cms.legalDocument('terms', 'es');
    await cms.legalDocumentVersion('terms', 1, 'es');
    expect(state.tags).toEqual([
      ...cmsCacheTagsFor('legal', 'terms'),
      ...cmsCacheTagsFor('legal', 'terms'),
    ]);
    expect(state.calls.map((call) => call.path)).toEqual([
      '/cms/legal/terms?locale=es',
      '/cms/legal/terms/versions/1?locale=es',
    ]);
  });

  it('an SEO entry', async () => {
    state.answer = () => ({
      status: 200,
      body: {
        path: '/',
        locale: 'es',
        title: 'JEIGER',
        description: null,
        ogMediaId: null,
        noindex: false,
      },
    });
    await cms.cmsSeo('/', 'es');
    expect(state.tags).toEqual(cmsCacheTagsFor('seo', '/'));
    expect(state.calls[0]?.path).toBe('/cms/seo?locale=es&path=%2F');
  });

  it('a signed-out menu, keyed on and forwarding only the edge country', async () => {
    state.inbound = new Map([
      ['cf-ipcountry', 'CA'],
      ['cf-ipcity', 'Toronto'],
    ]);
    state.answer = () => ({ status: 200, body: MENU(4) });
    const menu = await cms.cmsNavigation('web', false);
    expect(menu?.items.map((item) => item.id)).toEqual(['help']);
    expect(state.tags).toEqual(cmsCacheTagsFor('nav_menu', 'web'));
    expect(state.calls).toEqual([
      {
        path: '/cms/navigation/web?locale=es&platform=web',
        token: undefined,
        geo: { 'cf-ipcountry': 'CA' },
      },
    ]);
  });

  it('ignores an edge country that is not one', async () => {
    state.inbound = new Map([['cf-ipcountry', 'T1']]);
    state.answer = () => ({ status: 200, body: MENU(4) });
    await cms.cmsNavigation('footer', false);
    expect(state.calls[0]?.geo).toBeUndefined();
  });
});

describe('per-viewer reads carry the session and tag nothing', () => {
  it('a signed-in menu', async () => {
    state.token = 'tok';
    state.inbound = new Map([['cf-ipcountry', 'US']]);
    state.answer = () => ({ status: 200, body: MENU(2) });
    await cms.cmsNavigation('web', true);
    expect(state.tags).toEqual([]);
    expect(state.calls).toEqual([
      {
        path: '/cms/navigation/web?locale=es&platform=web',
        token: 'tok',
        geo: { 'cf-ipcountry': 'US' },
      },
    ]);
  });

  it('announcements, even for a signed-out visitor', async () => {
    state.answer = () => ({ status: 200, body: { items: [] } });
    expect(await cms.cmsAnnouncements()).toEqual([]);
    expect(state.tags).toEqual([]);
    expect(state.calls[0]?.path).toBe('/cms/announcements?locale=es&platform=web');
  });

  it('no /me/legal read without a session', async () => {
    expect(await cms.myLegalStatus()).toBeNull();
    expect(state.calls).toEqual([]);
  });
});

describe('fallbacks', () => {
  it('a menu never published is null — the surface draws its built-in one', async () => {
    state.answer = () => ({ status: 200, body: MENU(null) });
    expect(await cms.cmsNavigation('web', false)).toBeNull();
  });

  it('a menu that cannot be read is null too', async () => {
    state.answer = () => ({
      status: 503,
      body: { code: 'service_unavailable', message: '', fieldErrors: [] },
    });
    expect(await cms.cmsNavigation('footer', false)).toBeNull();
  });

  it('a published menu with no items for this viewer is a menu, not a fallback', async () => {
    state.answer = () => ({ status: 200, body: { menu: 'web', version: 5, items: [] } });
    expect(await cms.cmsNavigation('web', false)).toEqual({ menu: 'web', version: 5, items: [] });
  });

  it('a page that is not live is null; any other failure throws (and so is not cached)', async () => {
    state.answer = () => notFound;
    expect(await cms.cmsPage('gone', 'es')).toBeNull();
    state.answer = () => ({
      status: 500,
      body: { code: 'internal_error', message: '', fieldErrors: [] },
    });
    await expect(cms.cmsPage('about', 'es')).rejects.toThrow();
  });

  it('a slug that could never exist asks nothing', async () => {
    expect(await cms.cmsPage('../admin', 'es')).toBeNull();
    expect(state.calls).toEqual([]);
  });

  it('announcements that cannot be read are none', async () => {
    state.answer = () => ({ status: 502, body: {} });
    expect(await cms.cmsAnnouncements()).toEqual([]);
  });
});
