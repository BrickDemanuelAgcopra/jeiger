/**
 * `PortfolioService` — albums (P82 · `PAGE-1`; feature map §25 row 3).
 *
 * The shape rules are `portfolioAlbumViolations` (contracts, tested there);
 * what is asserted here is the service's own half: the cap counted under the
 * listing lock, a label nobody catalogued refused with a sentence that says
 * whether any exist, the status an edit keeps, the whole-order reorder and
 * the tombstone.
 */

import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import type { PortfolioAlbumStatus } from '@jeiger/contracts';

import type {
  PortfolioAlbumRow,
  PortfolioItemRow,
} from '../../../src/modules/business/portfolio/portfolio.entities.js';
import {
  AlbumRejectedError,
  PortfolioService,
  type AlbumWrite,
} from '../../../src/modules/business/portfolio/portfolio.service.js';
import { BUSINESS, OTHER_BUSINESS, OWNER } from './support/fakes.js';
import { recordingManager } from './support/recording-manager.js';

class FakePortfolioStore {
  readonly albums = new Map<string, PortfolioAlbumRow>();
  readonly items = new Map<string, PortfolioItemRow[]>();
  private next = 0;

  async insertAlbum(row: Partial<PortfolioAlbumRow>): Promise<PortfolioAlbumRow> {
    this.next += 1;
    const album = { ...row, id: `album-${String(this.next)}` } as PortfolioAlbumRow;
    this.albums.set(album.id, album);
    return album;
  }

  async findAlbum(id: string): Promise<PortfolioAlbumRow | null> {
    return this.albums.get(id) ?? null;
  }

  async lockAlbum(id: string): Promise<PortfolioAlbumRow | null> {
    return this.albums.get(id) ?? null;
  }

  async updateAlbum(id: string, patch: Partial<PortfolioAlbumRow>): Promise<void> {
    const row = this.albums.get(id);
    if (row !== undefined) this.albums.set(id, { ...row, ...patch });
  }

  async listAlbums(
    businessId: string,
    statuses: readonly PortfolioAlbumStatus[],
  ): Promise<PortfolioAlbumRow[]> {
    return [...this.albums.values()]
      .filter((album) => album.businessId === businessId && statuses.includes(album.status))
      .toSorted((a, b) => a.position - b.position);
  }

  async countAlbums(businessId: string): Promise<number> {
    return (await this.listAlbums(businessId, ['draft', 'published'])).length;
  }

  async itemsFor(ids: readonly string[]): Promise<Map<string, PortfolioItemRow[]>> {
    return new Map(ids.filter((id) => this.items.has(id)).map((id) => [id, this.items.get(id)!]));
  }

  async replaceItems(albumId: string, items: Partial<PortfolioItemRow>[]): Promise<void> {
    this.items.set(
      albumId,
      items.map((item, position) => ({ ...item, albumId, position }) as PortfolioItemRow),
    );
  }
}

function setup(config: Record<string, unknown> = {}, missingListing = false) {
  const store = new FakePortfolioStore();
  const values: Record<string, unknown> = {
    'business.portfolio_max_albums': 2,
    'business.portfolio_max_items_per_album': 5,
    'business.portfolio_labels': ['kitchen', 'bath'],
    'locale.default_currency': 'GBP',
    ...config,
  };
  const businesses = {
    getByIdOrSlug: async () => {
      if (missingListing) throw new NotFoundException();
      return { locationId: null };
    },
    configContext: async () => ({}),
  };
  const harness = recordingManager();
  const service = new PortfolioService(
    store as never,
    businesses as never,
    { get: async (key: string) => values[key] } as never,
    harness.dataSource,
  );
  return { service, store, harness };
}

function albumWrite(overrides: Partial<AlbumWrite> = {}): AlbumWrite {
  return {
    title: 'Kitchen refit',
    description: 'Before and after',
    costMinMinor: 1000,
    costMaxMinor: 5000,
    costCurrency: 'GBP',
    timelineDays: 10,
    cta: null,
    labels: ['kitchen'],
    items: [{ mediaId: 'm1', role: 'photo', caption: null }],
    publish: false,
    ...overrides,
  };
}

describe('create', () => {
  it('saves a draft with its cost as strings, at the next position, under the listing lock', async () => {
    const { service, harness } = setup();
    const created = await service.create(BUSINESS, albumWrite(), OWNER);
    expect(created.album).toMatchObject({
      status: 'draft',
      costMinMinor: '1000',
      costMaxMinor: '5000',
      position: 0,
      createdBy: OWNER,
    });
    expect(created.items).toEqual([
      { mediaId: 'm1', role: 'photo', caption: null, albumId: created.album.id, position: 0 },
    ]);
    expect(harness.callsOf('query')[0]?.args[1]).toEqual([`portfolio:${BUSINESS}`]);
  });

  it('publishes when asked, and stores an unpriced album as nulls', async () => {
    const { service } = setup({}, true);
    const created = await service.create(
      BUSINESS,
      albumWrite({ publish: true, costMinMinor: null, costMaxMinor: null, costCurrency: null }),
      OWNER,
    );
    expect(created.album).toMatchObject({
      status: 'published',
      costMinMinor: null,
      costMaxMinor: null,
    });
  });

  it('refuses beyond the album cap', async () => {
    const { service } = setup({ 'business.portfolio_max_albums': 1 });
    await service.create(BUSINESS, albumWrite(), OWNER);
    await expect(service.create(BUSINESS, albumWrite(), OWNER)).rejects.toBeInstanceOf(
      ConflictException,
    );
  });

  it('refuses a label nobody defined, saying whether any exist', async () => {
    const some = await setup()
      .service.create(BUSINESS, albumWrite({ labels: ['garden'] }), OWNER)
      .catch((error: unknown) => error);
    expect(some).toBeInstanceOf(AlbumRejectedError);
    expect((some as AlbumRejectedError).fieldErrors).toEqual([
      expect.objectContaining({
        code: 'label_not_catalogued',
        message: 'Not a defined label: garden.',
      }),
    ]);

    const none = await setup({ 'business.portfolio_labels': [] })
      .service.create(BUSINESS, albumWrite({ labels: ['garden'] }), OWNER)
      .catch((error: unknown) => error);
    expect((none as AlbumRejectedError).fieldErrors[0]?.message).toBe(
      'No album labels have been defined yet.',
    );
  });

  it('refuses the contract’s shape violations', async () => {
    const error = await setup()
      .service.create(BUSINESS, albumWrite({ items: [] }), OWNER)
      .catch((caught: unknown) => caught);
    expect((error as AlbumRejectedError).fieldErrors.map((field) => field.code)).toContain(
      'album_empty',
    );
  });
});

describe('update', () => {
  it('404s an unknown album and one that vanishes under the lock', async () => {
    const { service, store } = setup();
    await expect(service.update('nope', albumWrite())).rejects.toBeInstanceOf(NotFoundException);

    const created = await service.create(BUSINESS, albumWrite(), OWNER);
    store.lockAlbum = async () => null;
    await expect(service.update(created.album.id, albumWrite())).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('refuses a removed album', async () => {
    const { service } = setup();
    const created = await service.create(BUSINESS, albumWrite(), OWNER);
    await service.remove(created.album.id, null, null);
    await expect(service.update(created.album.id, albumWrite())).rejects.toBeInstanceOf(
      ConflictException,
    );
  });

  it('keeps a published album published without the flag, and a draft a draft', async () => {
    const { service } = setup();
    const draft = await service.create(BUSINESS, albumWrite(), OWNER);
    expect((await service.update(draft.album.id, albumWrite())).album.status).toBe('draft');
    expect((await service.update(draft.album.id, albumWrite({ publish: true }))).album.status).toBe(
      'published',
    );
    const kept = await service.update(
      draft.album.id,
      albumWrite({ costMinMinor: null, costMaxMinor: null, costCurrency: null }),
    );
    expect(kept.album).toMatchObject({ status: 'published', costMinMinor: null });
  });
});

describe('reorder', () => {
  it('writes each album’s new position', async () => {
    const { service, store } = setup();
    const first = await service.create(BUSINESS, albumWrite(), OWNER);
    const second = await service.create(BUSINESS, albumWrite(), OWNER);
    await service.reorder(BUSINESS, [second.album.id, first.album.id]);
    expect(store.albums.get(second.album.id)?.position).toBe(0);
    expect(store.albums.get(first.album.id)?.position).toBe(1);
  });

  it('refuses an order that is not every album exactly once', async () => {
    const { service } = setup();
    const first = await service.create(BUSINESS, albumWrite(), OWNER);
    await expect(service.reorder(BUSINESS, [])).rejects.toBeInstanceOf(BadRequestException);
    await expect(service.reorder(BUSINESS, ['stranger'])).rejects.toBeInstanceOf(
      BadRequestException,
    );
    await expect(service.reorder(BUSINESS, [first.album.id])).resolves.toBeUndefined();
  });
});

describe('remove and reads', () => {
  it('tombstones once and is idempotent', async () => {
    const { service, store } = setup();
    const created = await service.create(BUSINESS, albumWrite(), OWNER);
    expect(await service.remove(created.album.id, 'spam', OWNER)).toBe(true);
    expect(store.albums.get(created.album.id)).toMatchObject({
      status: 'removed',
      description: null,
      removalReason: 'spam',
    });
    expect(store.items.get(created.album.id)).toEqual([]);
    expect(await service.remove(created.album.id, 'spam', OWNER)).toBe(false);
    expect(await service.remove('nope', null, null)).toBe(false);
  });

  it('lists albums with their items, and an album with none as empty', async () => {
    const { service, store } = setup();
    const created = await service.create(BUSINESS, albumWrite(), OWNER);
    const bare = await store.insertAlbum({
      businessId: BUSINESS,
      status: 'draft',
      position: 1,
    });
    const listed = await service.listFor(BUSINESS, ['draft']);
    expect(listed.map((entry) => entry.items.length)).toEqual([1, 0]);
    expect((await service.require(bare.id)).items).toEqual([]);
    expect((await service.require(created.album.id)).items).toHaveLength(1);
    await expect(service.require('nope')).rejects.toBeInstanceOf(NotFoundException);
  });

  it('404s an album under another listing', async () => {
    const { service } = setup();
    const created = await service.create(BUSINESS, albumWrite(), OWNER);
    await expect(service.assertBelongsTo(created.album.id, BUSINESS)).resolves.toBeUndefined();
    await expect(service.assertBelongsTo(created.album.id, OTHER_BUSINESS)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    await expect(service.assertBelongsTo('nope', BUSINESS)).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('explains the rules from config', async () => {
    expect(await setup().service.rulesFor(BUSINESS)).toEqual({
      labels: ['kitchen', 'bath'],
      maxAlbums: 2,
      maxItemsPerAlbum: 5,
      currency: 'GBP',
    });
  });
});
