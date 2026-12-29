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
import { forwardedFromHeaders } from '@/lib/server/bff';
import { accessToken } from '@/lib/server/session';

export interface ResolvedImage {
  /** The widest rung, as the `src` fallback for a browser with no `srcset`. */
  readonly url: string;
  readonly width: number;
  readonly height: number;
  /** Height ÷ width, so a card can reserve the space before the bytes arrive. */
  readonly aspect: number;
  /**
   * The Private Detector's answer (`MED-1`; P85a): draw this covered until the
   * viewer asks to see it.
   *
   * Carried here rather than looked up per surface, because every surface that
   * draws a photograph has to honour it and one that forgot would be the hole
   * in the feature. It is the server's decision — `media.sensitive`, written
   * once when the item was moderated — and nothing in this app may re-derive
   * it: the scores are deliberately not on the wire.
   */
  readonly sensitive: boolean;
  /**
   * The **narrowest** rung, which is what a cover draws blurred.
   *
   * A cover that blurred {@link url} would have downloaded the full-size
   * picture, decoded it, and put it one devtools toggle away from a viewer who
   * has not asked to see it. The thumbnail is a few hundred bytes and carries
   * the shape rather than the content.
   */
  readonly previewUrl: string;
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

export interface MediaPayload {
  readonly id: string;
  readonly status: string;
  /**
   * `MediaSchema.sensitive`, required on the wire since P85a.
   *
   * Optional here and **absent reads as sensitive**, because this module does
   * not parse: an API that stopped sending the field would otherwise publish
   * every held photograph unasked. A safety control fails towards covering.
   */
  readonly sensitive?: boolean;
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
 * One media item **as this viewer may see it**, uncached.
 *
 * {@link cachedImage} is anonymous, so a photo of an entity that is not public
 * yet — a draft event's cover — is "not visible to you" there even for the
 * organizer who set it. The API answers a manager with a signed URL when the
 * request carries their session, so a page whose subject is not public asks
 * through here instead (owner, 2026-11-01: a Canva cover set on a draft did
 * not show on its own event page).
 */
export async function viewerImage(mediaId: string): Promise<ResolvedImage | undefined> {
  try {
    const token = await accessToken();
    if (token === undefined) return await cachedImage(mediaId);
    const media = await apiFetch<MediaPayload>({
      path: `/media/${mediaId}`,
      accessToken: token,
      forward: await forwardedFromHeaders(),
    });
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
 * A video a page may play (TASK-325 · `PAGE-2`, the Branded profile's video).
 *
 * Only what the media pipeline has finished with: `approved` by moderation and
 * carrying the transcoded `mp4`. A video still being transcoded or reviewed,
 * or a rejected one, resolves to nothing and is simply not drawn. One that
 * moderation marked sensitive is not drawn either — a still can sit behind a
 * cover a reader lifts, and a moving picture gets no such half-measure.
 */
export interface ResolvedVideo {
  readonly url: string;
  /** The poster frame, when the transcode produced one. */
  readonly posterUrl: string | undefined;
  readonly width: number | undefined;
  readonly height: number | undefined;
}

export function pickVideo(media: MediaPayload): ResolvedVideo | undefined {
  if (media.status !== 'approved' || media.sensitive !== false) return undefined;
  const mp4 = media.variants['mp4'];
  const url = mp4?.url ?? mp4?.signedUrl;
  if (mp4 === undefined || url === undefined) return undefined;
  const poster = media.variants['poster'];
  return {
    url,
    posterUrl: poster?.url ?? poster?.signedUrl,
    width: mp4.width ?? poster?.width,
    height: mp4.height ?? poster?.height,
  };
}

export async function cachedVideo(mediaId: string): Promise<ResolvedVideo | undefined> {
  'use cache';
  cacheLife('minutes');
  cacheTag(mediaCacheTag(mediaId));

  try {
    return pickVideo(await apiFetch<MediaPayload>({ path: `/media/${mediaId}` }));
  } catch {
    return undefined;
  }
}

/** The playable videos among some ids. Asked only for ids that are not pictures. */
export async function cachedVideos(
  mediaIds: readonly string[],
): Promise<Map<string, ResolvedVideo>> {
  const resolved = await Promise.all(
    mediaIds.map(async (id) => [id, await cachedVideo(id)] as const),
  );
  return new Map(
    resolved.filter((entry): entry is [string, ResolvedVideo] => entry[1] !== undefined),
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
  /** Required, so a caller that has a `MediaView` in hand cannot drop it. */
  readonly sensitive: boolean;
  readonly variants: Record<string, MediaVariantPayload>;
}): ResolvedImage | undefined {
  return pickVariant({
    id: '',
    status: media.status,
    sensitive: media.sensitive,
    variants: media.variants,
  });
}

/**
 * An image a surface may draw **unasked** — a covered one is not one
 * (`MED-1`, P85a; PRD §12 q633).
 *
 * The Private Detector's cover is a sentence, a button and room for three
 * more. A gallery tile, a review's photo strip, a dating card and somebody's
 * own library all have that room and draw the cover. A listing's banner, a
 * logo, a slideshow, a collection thumbnail and a search result do not — so
 * they draw nothing, and the entity renders the placeholder it already has for
 * one with no picture.
 *
 * Dropping is the safe direction and it is never *wrong*: it shows less than
 * it could. Drawing the photograph unasked is the one thing the feature exists
 * to prevent, and a grey rectangle with no control in it is a cover nobody can
 * act on. Which of the two a surface wants is the surface's decision, which is
 * why this is a helper rather than a rule inside the reader.
 */
export function drawableUnasked(image: ResolvedImage | undefined): ResolvedImage | undefined {
  return image === undefined || image.sensitive ? undefined : image;
}

/**
 * The same rule over a map of them, for a surface that resolved a page's worth
 * at once (an album, a post's photo strip, a row of sponsor logos).
 *
 * `cachedImages` itself stays faithful, because one of its callers — a review's
 * photographs — **does** draw the cover, and a reader that dropped for
 * everybody would have quietly taken the feature away from the surface that
 * has it.
 */
export function drawableUnaskedAll(
  images: ReadonlyMap<string, ResolvedImage>,
): Map<string, ResolvedImage> {
  return new Map([...images].filter(([, image]) => !image.sensitive));
}

/**
 * The first image of each of several entities, keyed by the id the caller gave.
 *
 * **A sensitive item is left out** (`MED-1`, P85a). A card, a cover, a logo and
 * a search thumbnail have nowhere to put a "View anyway" control and no room
 * for the sentence that would have to go with it, so the honest answer is the
 * placeholder the caller already draws for an entity with no picture — not a
 * photograph somebody is shown before they have been asked.
 *
 * A gallery is the other case and keeps them: it reads whole `MediaView`s
 * through {@link toResolvedImage}, and covering them is what the cover is for.
 */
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
    const drawable = drawableUnasked(image);
    if (drawable !== undefined) byEntity.set(entry.id, drawable);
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
  // `IMAGE_VARIANT_NAMES` is ascending, so the first rung is the narrowest.
  const narrowest = rungs[0] ?? widest;

  return {
    url: widest.url,
    width: widest.width,
    height: widest.height,
    aspect: widest.height / widest.width,
    sensitive: media.sensitive !== false,
    previewUrl: narrowest.url,
    srcSet: rungs.map((rung) => `${rung.url} ${rung.width}w`).join(', '),
  };
}
