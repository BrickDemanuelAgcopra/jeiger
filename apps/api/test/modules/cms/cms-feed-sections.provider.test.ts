/**
 * The home page's bands (P90 · `CMS-1`; feature map §35 row 1): live, in their
 * window, for the reader's region or everywhere, in the reader's language or
 * its fallback, with images turned into URLs by `MEDIA_CARDS` (approved only).
 */

import { beforeEach, describe, expect, it } from 'vitest';
import type { MediaView } from '@jeiger/contracts';

import type { ConfigStore } from '../../../src/modules/config/config-store.service.js';
import type { MediaCardsPort } from '../../../src/modules/content/media/media-cards.port.js';
import {
  CmsFeedSectionsProvider,
  imageUrlOf,
} from '../../../src/modules/cms/cms-feed-sections.provider.js';
import { CmsReadService } from '../../../src/modules/cms/cms-read.service.js';
import type { CmsStore } from '../../../src/modules/cms/cms.store.js';
import { FeedSectionRegistry } from '../../../src/modules/feed/feed-section.registry.js';
import { sectionBody } from './support/cms-bodies.js';
import { FakeCmsStore, RegionalConfigStore } from './support/cms-fakes.js';

const EDITOR = '0e0e0e0e-0000-4000-8000-000000000001';
const HERO = '0d0d0d0d-0000-4000-8000-000000000001';
const PENDING = '0d0d0d0d-0000-4000-8000-000000000002';
const NOW = new Date('2026-07-01T12:00:00Z');

const view = (url: string): MediaView =>
  ({ variants: { large: { url, width: 1600, height: 900 } } }) as unknown as MediaView;

class FakeMediaCards implements MediaCardsPort {
  asked: string[][] = [];
  async cardsFor(ids: readonly string[]): Promise<Map<string, MediaView>> {
    this.asked.push([...ids]);
    return new Map(
      ids.filter((id) => id === HERO).map((id) => [id, view(`https://cdn.example/${id}.webp`)]),
    );
  }
}

describe('CmsFeedSectionsProvider', () => {
  let store: FakeCmsStore;
  let media: FakeMediaCards;
  let provider: CmsFeedSectionsProvider;
  let registry: FeedSectionRegistry;

  async function live(key: string, body: unknown): Promise<void> {
    const row = await store.insertDraft({
      type: 'home_section',
      key,
      draftJson: body,
      updatedBy: EDITOR,
    });
    if (row === undefined) throw new Error('fixture collision');
    await store.forceLive(row.id, body, 1, NOW);
  }

  beforeEach(() => {
    store = new FakeCmsStore();
    media = new FakeMediaCards();
    registry = new FeedSectionRegistry();
    const config = new RegionalConfigStore();
    config.languages.set('MX', 'es');
    provider = new CmsFeedSectionsProvider(
      registry,
      store as unknown as CmsStore,
      new CmsReadService(store as unknown as CmsStore, config as unknown as ConfigStore),
      media,
    );
    provider.onModuleInit();
  });

  it('registers itself as the registry’s cms provider', () => {
    expect(registry.registered()).toEqual(['cms']);
  });

  it('serves live bands for the region or everywhere, inside their window', async () => {
    await live('everywhere', sectionBody());
    await live('mexico', sectionBody({ region: 'MX', afterPosition: 6 }));
    await live('britain', sectionBody({ region: 'GB' }));
    await live('winter', sectionBody({ startsAt: '2026-12-01T00:00:00Z' }));
    await live('spring', sectionBody({ endsAt: '2026-06-01T00:00:00Z' }));
    await store.insertDraft({
      type: 'home_section',
      key: 'draft',
      draftJson: sectionBody(),
      updatedBy: EDITOR,
    });

    const mx = await provider.sectionsFor({ region: 'MX', locationId: null }, NOW);
    expect(mx.map((section) => section.key)).toEqual(['everywhere', 'mexico']);
    const global = await provider.sectionsFor({ region: 'global', locationId: null }, NOW);
    expect(global.map((section) => section.key)).toEqual(['everywhere']);
  });

  it('speaks the reader’s language, then the region’s', async () => {
    await live(
      'hola',
      sectionBody({
        locales: {
          en: { title: 'Summer', subtitle: null },
          es: { title: 'Verano', subtitle: 'En la ciudad' },
        },
      }),
    );
    const [asked] = await provider.sectionsFor(
      { region: 'US', locationId: null, locale: 'es' },
      NOW,
    );
    expect(asked?.title).toBe('Verano');
    const [regional] = await provider.sectionsFor({ region: 'MX', locationId: null }, NOW);
    expect(regional?.title).toBe('Verano');
    const [fallback] = await provider.sectionsFor(
      { region: 'US', locationId: null, locale: 'de' },
      NOW,
    );
    expect(fallback?.title).toBe('Summer');
  });

  it('turns approved images into URLs in one batch, and draws the rest without one', async () => {
    await live(
      'featured',
      sectionBody({
        kind: 'featured_businesses',
        mediaId: HERO,
        items: [
          {
            mediaId: HERO,
            href: '/biz/cafe-luna',
            locales: { en: { title: 'Café Luna', subtitle: null } },
          },
          { mediaId: PENDING, href: null, locales: { en: { title: 'Pending', subtitle: null } } },
        ],
      }),
    );
    const [section] = await provider.sectionsFor({ region: 'US', locationId: null }, NOW);
    expect(media.asked).toEqual([[HERO, PENDING]]);
    expect(section).toMatchObject({
      kind: 'featured_businesses',
      imageUrl: `https://cdn.example/${HERO}.webp`,
      items: [
        {
          title: 'Café Luna',
          imageUrl: `https://cdn.example/${HERO}.webp`,
          href: '/biz/cafe-luna',
        },
        { title: 'Pending', imageUrl: null, href: null },
      ],
    });
  });

  it('asks the media port nothing when no band has an image', async () => {
    await live('plain', sectionBody());
    await provider.sectionsFor({ region: 'US', locationId: null }, NOW);
    expect(media.asked).toEqual([]);
  });

  it('prefers the widest variant', () => {
    const item = {
      variants: {
        thumb: { url: 'https://cdn.example/t.webp' },
        medium: { url: 'https://cdn.example/m.webp' },
      },
    } as unknown as MediaView;
    expect(imageUrlOf(item)).toBe('https://cdn.example/m.webp');
    expect(imageUrlOf(undefined)).toBeNull();
  });

  it('drops a picture marked sensitive and keeps the band (TASK-117m, q633)', () => {
    const item = {
      sensitive: true,
      variants: { large: { url: 'https://cdn.example/l.webp' } },
    } as unknown as MediaView;
    expect(imageUrlOf(item)).toBeNull();
  });

  it('reaches the page through the registry, in position order', async () => {
    await live('b', sectionBody({ afterPosition: 12 }));
    await live('a', sectionBody({ afterPosition: 0 }));
    const sections = await registry.sectionsFor({ region: 'US', locationId: null });
    expect(sections.map((section) => [section.key, section.afterPosition])).toEqual([
      ['a', 0],
      ['b', 12],
    ]);
  });
});
