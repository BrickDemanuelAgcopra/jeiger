/**
 * "Hand a model these pixels" — the question none of the other three
 * `MEDIA_*` ports answers (P84c · `PROF-4`, `AI-1`; ADR-098).
 *
 * `media.entity.ts` has said since P17 that the original bytes are kept partly
 * because "P85's detectors will want the pixels". P84c's Best Photo is the
 * first caller, so the shape is settled here rather than twice.
 *
 * ## Why not one of the three that exist
 *
 * - `MEDIA_LOOKUP` deliberately hands over "no rows, no storage keys, no
 *   moderation state" — it answers ownership with ids.
 * - `MEDIA_CARDS` mints URLs for **approved** items on the most public surface
 *   JEIGER has, which is the wrong filter: a photograph waiting for moderation
 *   is exactly the one its owner most wants advice about.
 * - `MEDIA_EVIDENCE` is the closest, and its `reviewUrls` is the right idea for
 *   a *person* — a reviewer opens a link in a browser JEIGER controls.
 *
 * ## Bytes, not a URL, and that is the whole decision
 *
 * Handing a vendor a signed URL would make **the vendor** fetch the object.
 * That turns a short-TTL bearer link for a private photograph into something a
 * third party holds, retries, logs and may cache, in a system JEIGER cannot
 * inspect — and `media.public_owner_types` refuses `profile` precisely so that
 * these objects are never reachable without one of our signatures. The AI
 * adapters have taken `Buffer`s since P27 for the same reason, and their own
 * header says so: "Bytes, never a URL JEIGER did not make."
 *
 * ## A derived variant, never `original_key`
 *
 * Three reasons, and the first is not the cost one:
 *
 * 1. **The original still carries its EXIF.** `MED-*`'s pipeline strips it on
 *    re-encode, so the original of a profile photograph may hold the GPS fix of
 *    somebody's home. A variant does not.
 * 2. It is already a format every adapter can send (`image/webp`, `image/jpeg`,
 *    `image/png`); an original may be a HEIC or a TIFF an adapter would drop.
 * 3. A vision call is billed per pixel, and a 4 000-pixel-wide upload costs
 *    several times what a 1 024-pixel one does to answer the same question.
 *
 * ## Ownership is the port's filter, not the caller's
 *
 * `bytesFor` takes the owner and returns nothing for an id that belongs to
 * somebody else — `mediaIdsFor`'s rule, and here it is load-bearing rather than
 * tidy, because the caller is about to send whatever comes back to a vendor. A
 * `rejected` item is absent for the opposite reason to `MEDIA_CARDS`': it is
 * not "not yet public", it is content moderation removed, and re-reading it to
 * a third party would undo the removal.
 */

import type { MediaOwnerType } from '@jeiger/contracts';

export const MEDIA_PIXELS = Symbol.for('jeiger:media:pixels');

/** One image's bytes, ready for `AiEnginePort.vision`. */
export interface MediaPixels {
  readonly mediaId: string;
  readonly data: Buffer;
  /** The variant's own content type, never the original's. */
  readonly mimeType: string;
  readonly width: number;
  readonly height: number;
}

export interface MediaPixelsRequest {
  /**
   * The widest variant at or below this is chosen; below every variant, the
   * narrowest is. A request, not a guarantee — the ladder clamps rather than
   * upscales, so a small upload has fewer rungs than a large one.
   */
  readonly maxWidth: number;
  /** Refuse an item whose chosen variant is bigger than this. */
  readonly maxBytes: number;
}

export interface MediaPixelsPort {
  /**
   * The bytes of one derived image variant per item, for items `ownerId` owns.
   *
   * A `Map`, for `cardsFor`'s reason: the caller has a batch and has to know
   * which produced nothing. Absent from it: an id owned by somebody else, a
   * video, an item moderation rejected, one whose variants have not been
   * produced yet, and one whose smallest variant is over `maxBytes`. Every one
   * of those reads to the caller as "there is no picture here", which is what
   * a caller assembling a prompt needs it to mean.
   */
  bytesFor(
    ownerType: MediaOwnerType,
    ownerId: string,
    mediaIds: readonly string[],
    request: MediaPixelsRequest,
  ): Promise<Map<string, MediaPixels>>;
}
