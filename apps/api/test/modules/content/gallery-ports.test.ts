/**
 * `GalleryService` — the branches `gallery.test.ts` does not reach with the
 * real publication service: the full-screen item's visibility rule, the three
 * ports it answers for other modules (`MEDIA_CARDS`, `MEDIA_EVIDENCE`,
 * `MEDIA_PIXELS`) and the variant ladder the pixel read picks from.
 */

import { describe, expect, it, vi } from 'vitest';
import type { MediaVariant } from '@jeiger/contracts';

import type { MediaRow } from '../../../src/modules/content/media/entities/media.entity.js';
import {
  GalleryNotVisibleError,
  GalleryService,
} from '../../../src/modules/content/media/gallery.service.js';
import type { Principal } from '../../../src/modules/identity/identity.types.js';

const OWNER = '11111111-2222-4333-8444-555555555555';
const created = new Date('2026-04-01T00:00:00Z');

const variant = (name: string, width: number): MediaVariant => ({
  name: name as MediaVariant['name'],
  key: `k/${name}`,
  contentType: 'image/webp',
  bytes: 10,
  width,
  height: width,
});

function row(overrides: Partial<MediaRow> = {}): MediaRow {
  return {
    id: 'm1',
    ownerType: 'business',
    ownerId: OWNER,
    kind: 'image',
    status: 'approved',
    sensitive: false,
    variants: { thumb: variant('thumb', 320) },
    caption: null,
    label: null,
    beforeAfter: null,
    position: 0,
    viewCount: 0,
    createdAt: created,
    updatedAt: created,
    ...overrides,
  } as MediaRow;
}

const principal = { id: OWNER } as Principal;

function service(
  options: {
    rows?: MediaRow[];
    visible?: boolean;
    manager?: boolean;
    links?: Record<string, { url?: string; signedUrl?: string }>;
    bytes?: (v: MediaVariant) => Buffer;
  } = {},
) {
  const store = {
    require: vi.fn(async () => options.rows?.[0] ?? row()),
    byIds: vi.fn(async () => options.rows ?? []),
  };
  const owners = {
    isVisible: vi.fn(async () => options.visible ?? true),
    canManage: vi.fn(async () => options.manager ?? false),
  };
  const publication = {
    linksFor: vi.fn(async () => options.links ?? {}),
    bytesOf: vi.fn(async (_row: unknown, v: MediaVariant) =>
      options.bytes === undefined ? Buffer.from(v.name) : options.bytes(v),
    ),
  };
  const config = { get: vi.fn(async () => 30) };
  return {
    store,
    owners,
    publication,
    gallery: new GalleryService(
      store as never,
      owners as never,
      publication as never,
      config as never,
    ),
  };
}

describe('the full-screen item', () => {
  it('refuses an item on an entity the viewer cannot see', async () => {
    const h = service({ visible: false });
    await expect(h.gallery.item(principal, 'm1')).rejects.toBeInstanceOf(GalleryNotVisibleError);
  });

  it('shows an approved item to anybody without asking about management', async () => {
    const h = service({ links: { thumb: { url: 'https://cdn/thumb' } } });
    const view = await h.gallery.item(null, 'm1');
    expect(view).toMatchObject({
      id: 'm1',
      variants: { thumb: { url: 'https://cdn/thumb' } },
      createdAt: created.toISOString(),
    });
    expect(h.owners.canManage).not.toHaveBeenCalled();
  });

  it('shows a pending item only to a manager', async () => {
    const pending = [row({ status: 'pending' })];
    await expect(service({ rows: pending }).gallery.item(null, 'm1')).rejects.toThrow(
      'No such business, or it is not visible to you.',
    );
    await expect(
      service({ rows: pending, manager: false }).gallery.item(principal, 'm1'),
    ).rejects.toBeInstanceOf(GalleryNotVisibleError);
    expect(
      (await service({ rows: pending, manager: true }).gallery.item(principal, 'm1')).status,
    ).toBe('pending');
  });
});

describe('MEDIA_CARDS', () => {
  it('answers nothing for no ids, and only approved items otherwise', async () => {
    const empty = service();
    expect((await empty.gallery.cardsFor([])).size).toBe(0);
    expect(empty.store.byIds).not.toHaveBeenCalled();

    const h = service({ rows: [row(), row({ id: 'm2', status: 'pending' })] });
    expect([...(await h.gallery.cardsFor(['m1', 'm2'])).keys()]).toEqual(['m1']);
  });
});

describe('MEDIA_EVIDENCE', () => {
  it('describes an item, or null', async () => {
    expect(await service().gallery.describe('m1')).toBeNull();
    expect(await service({ rows: [row()] }).gallery.describe('m1')).toEqual({
      id: 'm1',
      ownerType: 'business',
      ownerId: OWNER,
      kind: 'image',
      status: 'approved',
    });
  });

  it('answers the largest link of every non-rejected image, preferring the CDN url', async () => {
    const empty = service();
    expect((await empty.gallery.reviewUrls([])).size).toBe(0);

    const cdn = service({
      rows: [row(), row({ id: 'gone', status: 'rejected' }), row({ id: 'vid', kind: 'video' })],
      links: { thumb: { url: 'thumb-url' }, large: { url: 'large-url' } },
    });
    expect([...(await cdn.gallery.reviewUrls(['m1', 'gone', 'vid'])).entries()]).toEqual([
      ['m1', 'large-url'],
    ]);

    const signed = service({ rows: [row()], links: { small: { signedUrl: 'signed' } } });
    expect((await signed.gallery.reviewUrls(['m1'])).get('m1')).toBe('signed');

    const none = service({ rows: [row()], links: {} });
    expect((await none.gallery.reviewUrls(['m1'])).size).toBe(0);
  });
});

describe('MEDIA_PIXELS', () => {
  const request = { maxWidth: 800, maxBytes: 1_000 };

  it('answers nothing for no ids', async () => {
    const h = service();
    expect((await h.gallery.bytesFor('business', OWNER, [], request)).size).toBe(0);
    expect(h.store.byIds).not.toHaveBeenCalled();
  });

  it('reads only this owner’s non-rejected images, at the widest variant that fits', async () => {
    const h = service({
      rows: [
        row({
          variants: {
            thumb: variant('thumb', 320),
            medium: variant('medium', 800),
            large: variant('large', 1600),
          },
        }),
        row({ id: 'theirs', ownerId: 'someone-else' }),
        row({ id: 'other-type', ownerType: 'profile' }),
        row({ id: 'video', kind: 'video' }),
        row({ id: 'rejected', status: 'rejected' }),
      ],
    });

    const found = await h.gallery.bytesFor('business', OWNER, ['m1'], request);

    expect([...found.keys()]).toEqual(['m1']);
    expect(found.get('m1')).toEqual({
      mediaId: 'm1',
      data: Buffer.from('medium'),
      mimeType: 'image/webp',
      width: 800,
      height: 800,
    });
    // The row travels with the variant: its `published` names the bucket (TASK-117f).
    expect(h.publication.bytesOf).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'm1' }),
      variant('medium', 800),
      1_000,
    );
  });

  it('falls back to the narrowest variant when none fits, and skips an item with none', async () => {
    const h = service({
      rows: [
        row({ variants: { large: variant('large', 1600), medium: variant('medium', 1200) } }),
        row({ id: 'bare', variants: {} }),
      ],
    });
    const found = await h.gallery.bytesFor('business', OWNER, ['m1', 'bare'], request);
    expect([...found.keys()]).toEqual(['m1']);
    expect(found.get('m1')?.width).toBe(1200);
  });

  it('leaves out an item whose bytes cannot be read, whatever was thrown', async () => {
    const h = service({
      rows: [row(), row({ id: 'm2' })],
      bytes: (v) => {
        if (v.key === 'k/thumb') throw new Error('too big');
        return Buffer.from('x');
      },
    });
    expect((await h.gallery.bytesFor('business', OWNER, ['m1', 'm2'], request)).size).toBe(0);

    const odd = service({
      rows: [row()],
      bytes: () => {
        throw 'gone';
      },
    });
    expect((await odd.gallery.bytesFor('business', OWNER, ['m1'], request)).size).toBe(0);
  });
});

describe('the gallery', () => {
  it('refuses a gallery the viewer cannot see', async () => {
    await expect(
      service({ visible: false }).gallery.gallery(null, {
        ownerType: 'business',
        ownerId: OWNER,
        order: 'position',
      }),
    ).rejects.toBeInstanceOf(GalleryNotVisibleError);
  });
});
