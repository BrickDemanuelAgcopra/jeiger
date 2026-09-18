/**
 * "Show a reviewer this image" — the question neither `MEDIA_LOOKUP` nor
 * `MEDIA_CARDS` answers (P70 · `VER-1`; ADR-078).
 *
 * Feature map §30's review queue puts a selfie beside the profile's photos in
 * front of a person. Neither existing port fits:
 *
 * - `MEDIA_LOOKUP` answers ownership with ids and counts and "no rows, no
 *   storage keys, no moderation state" — but a verification must refuse a
 *   selfie somebody else uploaded, or one moderation rejected, so it needs the
 *   owner and the status of one item.
 * - `MEDIA_CARDS` renders **approved** items for the public home feed. A selfie
 *   waiting for moderation is exactly what a reviewer must still be able to see,
 *   and a verification selfie is never public (`media.public_owner_types`
 *   refuses the `verification` owner type), so the URL is always signed.
 *
 * So this is a third port, on `GalleryService` like `MEDIA_CARDS`, because
 * minting a URL is `MediaPublicationService`'s rule. **It does not decide who
 * may look**: its one caller is a controller guarded by
 * `permission.verification.read`, and the owner's own reads go through the
 * ordinary gallery route and `MediaOwnerRegistry`.
 */

import type { MediaKind, MediaOwnerType, MediaStatus } from '@jeiger/contracts';

export const MEDIA_EVIDENCE = Symbol.for('jeiger:media:evidence');

export interface MediaEvidenceFacts {
  readonly id: string;
  readonly ownerType: MediaOwnerType;
  readonly ownerId: string;
  readonly kind: MediaKind;
  readonly status: MediaStatus;
}

export interface MediaEvidencePort {
  /** The owner, kind and moderation state of one item, or `null` when it does not exist. */
  describe(mediaId: string): Promise<MediaEvidenceFacts | null>;

  /**
   * A short-lived URL to the largest image variant of each item that is not
   * `rejected`. Absent from the map: missing, rejected, or a video.
   */
  reviewUrls(mediaIds: readonly string[]): Promise<Map<string, string>>;
}
