import 'server-only';

/**
 * Media ids → something a page can put in an `<img>` (`MED-1`, `BIZ-6`).
 *
 * ## Why this file exists at all
 *
 * `SearchResultCardSchema` carries `imageIds` and says so in its own comment —
 * "Media ids, first is the card image. **Resolved to URLs by the caller.**"
 * The masonry feed does not need this (its cards arrive with variants already
 * attached), but a page of twenty search results does, and there is **no batch
 * media endpoint**: `MediaCardsPort.cardsFor` is internal to `apps/api` and the
 * only public read is `GET /media/:id`.
 *
 * So twenty results cost twenty reads. Two things make that acceptable rather
 * than merely tolerated:
 *
 * 1. **They are cached.** `GET /media/:id` is `@Public()` and its answer is
 *    identical for every visitor, so `"use cache"` applies with nothing
 *    personal to key on — the second visitor to a popular search pays nothing.
 * 2. **They are concurrent and they are on the cluster network**, not the
 *    public ingress; `apps/web` talks to `api-core` directly.
 *
 * A batch endpoint would still be better and is recorded in PRD §12.
 *
 * ## `minutes`, and the reason is not staleness
 *
 * A media row barely changes. The lifetime is short because a **private**
 * item's URL is signed and bounded by `media.signed_url_ttl_seconds`, and a
 * cached signed URL that outlives its signature is a broken image with no
 * error. `minutes` is comfortably inside any sane TTL; a longer profile would
 * be trading a real failure for a saving nobody would notice.
 *
 * ## A missing image is not an error
 *
 * Every failure here resolves to `undefined` and the card renders its
 * placeholder. A moderated-away photo, an id from a stale index, an API blip —
 * none of them should cost the visitor a result.
 */

import { cacheLife, cacheTag } from 'next/cache';
import { IMAGE_VARIANT_NAMES } from '@jeiger/contracts';

import { apiFetch } from '@/lib/server/api-client';

export interface ResolvedImage {
  /** The widest rung, as the `src` fallback for a browser with no `srcset`. */
  readonly url: string;
  readonly width: number;
  readonly height: number;
  /** Height ÷ width, so a card can reserve the space before the bytes arrive. */
  readonly aspect: number;
  /**
   * Every rung, as a `srcset`.
   *
   * The whole ladder rather than one chosen size, because the *caller* knows
   * how big the image will be rendered and this module does not — a 56-pixel
   * search thumbnail and a full-width listing cover are the same media item.
   * Picking here would mean either sending a thumbnail to a cover or a large
   * to a thumbnail, and the second is the one that shows up in a Lighthouse
   * score.
   */
  readonly srcSet: string;
}

/**
 * One variant as the wire carries it. `width`/`height` are optional because
 * P71's `audio` variant (a voice note) has no dimensions; `pickVariant` reads
 * the image ladder only and skips a rung without them.
 */
interface MediaVariantPayload {
  readonly width?: number;
  readonly height?: number;
  readonly url?: string;
  readonly signedUrl?: string;
}

interface MediaPayload {
  readonly id: string;
  readonly status: string;
  readonly variants: Record<string, MediaVariantPayload>;
}

/** The cache tag for one item, so a moderation action could invalidate it precisely. */
export function mediaCacheTag(mediaId: string): string {
  return `media:${mediaId}`;
}

/**
 * One media item, as a URL and its dimensions.
 *
 * Anonymous by construction: no token is read here and none could be — a
 * `"use cache"` scope may not call `cookies()`. That is what makes the answer
 * shareable between visitors.
 */
export async function cachedImage(mediaId: string): Promise<ResolvedImage | undefined> {
  'use cache';
  cacheLife('minutes');
  cacheTag(mediaCacheTag(mediaId));

  try {
    const media = await apiFetch<MediaPayload>({ path: `/media/${mediaId}` });
    return pickVariant(media);
  } catch {
    return undefined;
  }
}

/**
 * Several at once.
 *
 * `Promise.all` rather than a loop, because the round trips are independent and
 * a page of twenty results served sequentially would be twenty latencies in a
 * row. The cache means a repeated id across two cards is one fetch.
 */
export async function cachedImages(
  mediaIds: readonly string[],
): Promise<Map<string, ResolvedImage>> {
  const resolved = await Promise.all(
    mediaIds.map(async (id) => [id, await cachedImage(id)] as const),
  );

  return new Map(
    resolved.filter((entry): entry is [string, ResolvedImage] => entry[1] !== undefined),
  );
}

/**
 * A media item this app has **already fetched**, as a renderable image.
 *
 * `GET /galleries/:ownerType/:ownerId` answers with whole `MediaView`s —
 * variants, URLs and all — so a page that has a gallery in hand has everything
 * `cachedImage` would go and ask for. Calling it anyway was a round trip per
 * photo for data already on the page, and it was wrong as well as wasteful: a
 * gallery shows a manager their own pending uploads, which `/media/:id` would
 * answer for and `cachedImage` drops.
 *
 * Same reader, same rules, no request.
 */
export function toResolvedImage(media: {
  readonly status: string;
  readonly variants: Record<string, MediaVariantPayload>;
}): ResolvedImage | undefined {
  return pickVariant({ id: '', status: media.status, variants: media.variants });
}

/** The first image of each of several entities, keyed by the id the caller gave. */
export async function cardImages(
  entities: readonly { readonly id: string; readonly imageIds: readonly string[] }[],
): Promise<Map<string, ResolvedImage>> {
  const firsts = entities
    .map((entity) => ({ id: entity.id, mediaId: entity.imageIds[0] }))
    .filter((entry): entry is { id: string; mediaId: string } => entry.mediaId !== undefined);

  const images = await cachedImages(firsts.map((entry) => entry.mediaId));

  const byEntity = new Map<string, ResolvedImage>();
  for (const entry of firsts) {
    const image = images.get(entry.mediaId);
    if (image !== undefined) byEntity.set(entry.id, image);
  }
  return byEntity;
}

/**
 * The ladder, as a `src` and a `srcset`.
 *
 * `IMAGE_VARIANT_NAMES` is the ladder in ascending width and is fixed in
 * `@jeiger/contracts` rather than derived from whatever keys a row happens to
 * carry — `feed.presenter.ts` walks the same list for the same reason: it is
 * what lets a client build a `srcset` without sorting, and it excludes `poster`
 * and `mp4`, which are a video's and not a still's.
 *
 * `url` is a CDN path on an approved item whose owner type is public;
 * `signedUrl` is the short-TTL alternative. Exactly one is present per variant
 * (`MediaPublicationService.linksFor`), so this takes whichever it finds rather
 * than deciding which one a listing "should" have — that decision is `MED-1`'s
 * and is made on the server that knows the moderation state.
 */
function pickVariant(media: MediaPayload): ResolvedImage | undefined {
  // Never render a pending or rejected item. The API already filters these out
  // of a gallery; a card that resolved one by id would be the hole in that.
  if (media.status !== 'approved') return undefined;

  const rungs = IMAGE_VARIANT_NAMES.flatMap((name) => {
    const variant = media.variants[name];
    const url = variant?.url ?? variant?.signedUrl;
    if (variant === undefined || url === undefined) return [];
    const { width, height } = variant;
    if (width === undefined || height === undefined || width <= 0 || height <= 0) return [];

    return [{ url, width, height }];
  });

  // A video whose transcode has not finished has no image variants at all, and
  // neither does an item whose ladder a deployment has renamed. Both are "no
  // card image", which every caller already handles.
  const widest = rungs.at(-1);
  if (widest === undefined) return undefined;

  return {
    url: widest.url,
    width: widest.width,
    height: widest.height,
    aspect: widest.height / widest.width,
    srcSet: rungs.map((rung) => `${rung.url} ${rung.width}w`).join(', '),
  };
}
