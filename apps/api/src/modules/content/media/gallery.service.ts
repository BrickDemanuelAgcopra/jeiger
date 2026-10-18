/**
 * Feature map §17's read side: browse, full-screen, popular photos, slideshow.
 *
 * Four questions, one visibility rule, and it is the rule that makes this a
 * service rather than four controller methods:
 *
 * > **A viewer who cannot manage the entity sees `approved` items only. The
 * > manager sees everything, because a photo held for moderation that vanished
 * > from its owner's own gallery looks like a lost upload.**
 *
 * "Can manage" and "can see the entity at all" are both the owning module's
 * answers (`MediaOwnerRegistry`), so a private group's gallery is a 404 for a
 * non-member without this file knowing what a group is.
 */

import { Injectable, Logger } from '@nestjs/common';
import {
  IMAGE_VARIANT_NAMES,
  type GalleryOrder,
  type MediaOwnerType,
  type MediaVariant,
  type MediaVariants,
  type MediaView,
} from '@jeiger/contracts';

import type { MediaCardsPort } from './media-cards.port.js';
import type { MediaEvidenceFacts, MediaEvidencePort } from './media-evidence.port.js';
import type { MediaPixels, MediaPixelsPort, MediaPixelsRequest } from './media-pixels.port.js';

import { ConfigStore } from '../../config/config-store.service.js';
import type { Principal } from '../../identity/identity.types.js';
import type { MediaRow } from './entities/media.entity.js';
import { GALLERY_MAX_PAGE_SIZE } from './media.constants.js';
import { MediaStore } from './media.store.js';
import { MediaOwnerRegistry } from './owners/media-owner.registry.js';
import { MediaPublicationService } from './publication.service.js';

export class GalleryNotVisibleError extends Error {
  constructor(readonly ownerType: MediaOwnerType) {
    super(`No such ${ownerType}, or it is not visible to you.`);
    this.name = 'GalleryNotVisibleError';
  }
}

export interface GalleryRequest {
  readonly ownerType: MediaOwnerType;
  readonly ownerId: string;
  readonly order: GalleryOrder;
  readonly limit?: number | undefined;
}

/**
 * The widest image variant at or below `maxWidth`, or the narrowest there is.
 *
 * "Or the narrowest" rather than "or nothing": the ladder clamps rather than
 * upscales, so a small upload can have only a `thumb` — and a thumbnail is a
 * worse image to ask a model about than a large one, but it is a far better one
 * than no image at all, which would silently drop that photo out of a ranking
 * of every photo somebody has.
 */
function pickVariant(
  row: { readonly variants: MediaVariants },
  maxWidth: number,
): MediaVariant | undefined {
  const ladder = IMAGE_VARIANT_NAMES.map((name) => (row.variants as MediaVariants)[name]).filter(
    (variant): variant is MediaVariant => variant !== undefined,
  );
  if (ladder.length === 0) return undefined;

  const ascending = ladder.toSorted((a, b) => a.width - b.width);
  return ascending.findLast((variant) => variant.width <= maxWidth) ?? ascending[0];
}

@Injectable()
export class GalleryService implements MediaCardsPort, MediaEvidencePort, MediaPixelsPort {
  private readonly logger = new Logger(GalleryService.name);

  constructor(
    private readonly store: MediaStore,
    private readonly owners: MediaOwnerRegistry,
    private readonly publication: MediaPublicationService,
    private readonly config: ConfigStore,
  ) {}

  /**
   * One entity's gallery.
   *
   * `position` and `recent` are the browse and the slideshow; `popular` is
   * §17's ranking and is always `approved`-only regardless of the viewer,
   * because "the most viewed photo here" is a public statement and a pending
   * item has not earned one.
   */
  async gallery(principal: Principal | null, request: GalleryRequest): Promise<MediaView[]> {
    if (!(await this.owners.isVisible(request.ownerType, request.ownerId, principal))) {
      throw new GalleryNotVisibleError(request.ownerType);
    }

    const manager =
      principal !== null &&
      (await this.owners.canManage(request.ownerType, request.ownerId, principal));
    const limit = Math.min(request.limit ?? GALLERY_MAX_PAGE_SIZE, GALLERY_MAX_PAGE_SIZE);

    const rows =
      request.order === 'popular'
        ? await this.store.popular(
            request.ownerType,
            request.ownerId,
            await this.popularWindowStart(),
            limit,
          )
        : await this.store.gallery({
            ownerType: request.ownerType,
            ownerId: request.ownerId,
            ...(manager ? {} : { status: 'approved' as const }),
            limit,
          });

    const ordered = request.order === 'recent' ? sortByRecency(rows) : rows;
    return Promise.all(ordered.map(async (row) => this.view(row)));
  }

  /**
   * The full-screen viewer's payload for one item.
   *
   * The view is *not* counted here. Counting on a read would make a gallery
   * browse twenty writes and would let anyone inflate a ranking by refreshing;
   * the count is an explicit call from the viewer (`POST /media/:id/view`),
   * which is at least a deliberate action by a signed-in person.
   */
  async item(principal: Principal | null, mediaId: string): Promise<MediaView> {
    const row = await this.store.require(mediaId);
    if (!(await this.owners.isVisible(row.ownerType, row.ownerId, principal))) {
      throw new GalleryNotVisibleError(row.ownerType);
    }

    if (row.status !== 'approved') {
      const manager =
        principal !== null && (await this.owners.canManage(row.ownerType, row.ownerId, principal));
      if (!manager) throw new GalleryNotVisibleError(row.ownerType);
    }

    return this.view(row);
  }

  /**
   * `MEDIA_CARDS` — the renderable view of several items, for another module.
   *
   * `approved` only, whoever is asking, and that is the difference between this
   * and every other read in this file: the gallery reads above take a
   * `Principal` and show a manager their own pending uploads, while this
   * answers "may everybody see this", because its caller is the public home
   * feed. There is no principal parameter to forget.
   *
   * An id that is missing, pending or rejected is simply absent from the map.
   * See `media-cards.port.ts`.
   */
  async cardsFor(mediaIds: readonly string[]): Promise<Map<string, MediaView>> {
    if (mediaIds.length === 0) return new Map();

    const rows = (await this.store.byIds(mediaIds)).filter((row) => row.status === 'approved');
    const views = await Promise.all(
      rows.map(async (row) => [row.id, await this.view(row)] as const),
    );

    return new Map(views);
  }

  /** `MEDIA_EVIDENCE` (P70): one item's owner and state. See `media-evidence.port.ts`. */
  async describe(mediaId: string): Promise<MediaEvidenceFacts | null> {
    const [row] = await this.store.byIds([mediaId]);
    return row === undefined
      ? null
      : {
          id: row.id,
          ownerType: row.ownerType,
          ownerId: row.ownerId,
          kind: row.kind,
          status: row.status,
        };
  }

  /**
   * `MEDIA_EVIDENCE` (P70): a signed URL to the largest image variant of each
   * item a reviewer may be shown — any state but `rejected`. A published item
   * answers its CDN URL, which is the same bytes.
   */
  async reviewUrls(mediaIds: readonly string[]): Promise<Map<string, string>> {
    if (mediaIds.length === 0) return new Map();
    const rows = (await this.store.byIds(mediaIds)).filter(
      (row) => row.kind === 'image' && row.status !== 'rejected',
    );
    const entries = await Promise.all(
      rows.map(async (row) => {
        const links = await this.publication.linksFor(row);
        const largest = [...IMAGE_VARIANT_NAMES]
          .toReversed()
          .map((name) => links[name])
          .find((link) => link !== undefined);
        const url = largest?.url ?? largest?.signedUrl;
        return url === undefined ? undefined : ([row.id, url] as const);
      }),
    );
    return new Map(entries.filter((entry) => entry !== undefined));
  }

  /**
   * `MEDIA_PIXELS` (P84c): one derived variant's bytes per item, for items this
   * owner owns. See `media-pixels.port.ts` for why bytes rather than a URL and
   * why a variant rather than `original_key`.
   *
   * Sequential rather than `Promise.all`: this is `request.maxBytes` of heap
   * per item and a page of a profile's photographs at once, so the concurrency
   * that makes `cardsFor` fast is the concurrency that would put a worker's
   * memory in the hands of how many photos somebody uploaded.
   */
  async bytesFor(
    ownerType: MediaOwnerType,
    ownerId: string,
    mediaIds: readonly string[],
    request: MediaPixelsRequest,
  ): Promise<Map<string, MediaPixels>> {
    if (mediaIds.length === 0) return new Map();

    const rows = (await this.store.byIds(mediaIds)).filter(
      (row) =>
        row.ownerType === ownerType &&
        row.ownerId === ownerId &&
        row.kind === 'image' &&
        row.status !== 'rejected',
    );

    const found = new Map<string, MediaPixels>();
    for (const row of rows) {
      const variant = pickVariant(row, request.maxWidth);
      if (variant === undefined) continue;
      try {
        // oxlint-disable-next-line no-await-in-loop -- see the docstring.
        const data = await this.publication.bytesOf(row, variant, request.maxBytes);
        found.set(row.id, {
          mediaId: row.id,
          data,
          mimeType: variant.contentType,
          width: variant.width,
          height: variant.height,
        });
      } catch (error) {
        // Over the ceiling, or gone from the store. Absent reads to the caller
        // as "there is no picture here", which is a thing it already handles.
        this.logger.warn(
          `could not read pixels for media ${row.id}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
    return found;
  }

  /** Turn a row into the wire shape, minting a URL per variant. */
  async view(row: MediaRow): Promise<MediaView> {
    return {
      id: row.id,
      ownerType: row.ownerType,
      ownerId: row.ownerId,
      kind: row.kind,
      status: row.status,
      // P85a: every surface that draws an item is told whether to blur it.
      // A client cannot work this out — the signals are not on the wire, and
      // deliberately so: `moderation_json` names what a detector concluded
      // about somebody's photograph and is a moderator's to read.
      sensitive: row.sensitive,
      variants: await this.publication.linksFor(row),
      caption: row.caption,
      label: row.label,
      beforeAfter: row.beforeAfter,
      position: row.position,
      viewCount: row.viewCount,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  private async popularWindowStart(): Promise<Date> {
    const days = await this.config.get('media.popular_window_days');
    return new Date(Date.now() - days * 24 * 60 * 60 * 1_000);
  }
}

/** Newest first. Kept out of SQL so `position` stays the store's one ordering. */
function sortByRecency(rows: readonly MediaRow[]): MediaRow[] {
  return rows.toSorted((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
}
