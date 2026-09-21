/**
 * Where media objects live in the two buckets.
 *
 * One function per key shape, in one file, because the layout is load-bearing
 * in three places that must agree: the upload writes it, the promotion to the
 * public bucket copies it under the *same* suffix, and a deletion sweeps the
 * prefix. Three hand-built template strings would eventually differ by a slash
 * and leave objects nobody can find.
 *
 * Two properties the layout has on purpose:
 *
 *  - **The media id is a path segment**, so every object belonging to one item
 *    shares a prefix and a deletion is `deletePrefix` rather than a list of
 *    keys the row has to have recorded correctly.
 *  - **The key is the same in both buckets.** Promotion copies private → public
 *    under an identical key, so the CDN URL is derivable from the variant's
 *    stored key and nothing has to keep a second one in step.
 */

import type { AUDIO_VARIANT_NAME, MediaOwnerType, MediaVariantName } from '@jeiger/contracts';

import { assertValidObjectKey } from '../../../infra/storage/storage.service.js';
import { MEDIA_KEY_PREFIX } from './media.constants.js';

/** `media/<ownerType>/<ownerId>/<mediaId>/` — everything for one item. */
export function mediaPrefix(ownerType: MediaOwnerType, ownerId: string, mediaId: string): string {
  return `${MEDIA_KEY_PREFIX}/${ownerType}/${ownerId}/${mediaId}/`;
}

/**
 * The uploaded bytes, exactly as they arrived.
 *
 * Private bucket only, always. It is moderation evidence — what an appeal
 * argues about — and it is the one object that has *not* been through the
 * re-encode, so serving it would hand out whatever was appended after the PNG
 * header. For the same reason P85a's detectors are shown a **derived variant**
 * rather than this: it still carries its EXIF (ADR-099).
 */
export function originalKey(
  ownerType: MediaOwnerType,
  ownerId: string,
  mediaId: string,
  ext: string,
): string {
  return assertValidObjectKey(`${mediaPrefix(ownerType, ownerId, mediaId)}original.${ext}`);
}

/** One derived file. `format` is the extension the re-encode produced. */
export function variantKey(
  ownerType: MediaOwnerType,
  ownerId: string,
  mediaId: string,
  variant: MediaVariantName | typeof AUDIO_VARIANT_NAME,
  format: string,
): string {
  return assertValidObjectKey(`${mediaPrefix(ownerType, ownerId, mediaId)}${variant}.${format}`);
}
