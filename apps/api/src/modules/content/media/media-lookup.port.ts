/**
 * The three questions another module may ask `modules/content` about media.
 *
 * P18 and P20 have to ask them and may read `media` for none — CLAUDE.md's
 * module rule — and this module deliberately does not export `MediaStore`:
 *
 * - **"Does this profile have a photo?"** The completion engine counts one as
 *   an element of a complete profile (`PROF-1` gives the profile a media
 *   library; a dating profile with no photo is not finished).
 * - **"Which media does this account own?"** A `photo_prompt_answers` value is
 *   a media id, and without this the answer could point at somebody else's
 *   gallery — an id copied or guessed would then render on this profile,
 *   because it is being read through a *profile* rather than through its own
 *   owner's gallery route.
 * - **"Which media does this entity own?"** The same question, generalised, and
 *   P20 is why: `products.images` is an ordering of media ids, so `BIZ-3` needs
 *   the identical guard over a product rather than over a profile. Added as a
 *   third method rather than by widening `profileMediaIds`, because that one is
 *   deliberately narrow — it takes a *user* id and can never be pointed at
 *   another owner type by mistake.
 *
 * So it is a **narrow port**, the arrangement `REJECTED_HASH_LOOKUP` already
 * uses inside this folder: a token, an interface, and `useExisting: MediaStore`.
 * The consumer sees a count and a list of ids — no rows, no storage keys, no
 * moderation state — so a module that grew a fourth reason to read `media` would
 * have to come back and say so.
 *
 * The *other* direction — "who may see this profile's photos" — is not here.
 * That is `MediaOwnerRegistry`, into which `modules/profile` registers its own
 * contributor, and keeping the two seams separate is what stops the pair
 * becoming a module cycle.
 */

import type { MediaKind, MediaOwnerType } from '@jeiger/contracts';

export const MEDIA_LOOKUP = Symbol.for('jeiger:media:lookup');

export interface MediaLookupPort {
  /**
   * Items of one kind an entity carries.
   *
   * Counts `pending` and `approved`, not `rejected` — the same rule the upload
   * limit uses, and the right one here too: a photo waiting for moderation is a
   * photo the owner has supplied, and telling them their profile is incomplete
   * until a queue drains would be a worse answer than counting it.
   */
  countFor(ownerType: MediaOwnerType, ownerId: string, kind: MediaKind): Promise<number>;

  /** The ids of the media in one person's own profile album. */
  profileMediaIds(userId: string): Promise<string[]>;

  /**
   * The ids of the media one entity owns, whatever its state.
   *
   * `pending` and `rejected` items are included, for the reason `countFor`
   * counts them: the question is *ownership*, not visibility. A product owner
   * arranging a gallery while moderation runs is arranging their own photos,
   * and the gallery route decides separately what a viewer sees.
   *
   * P71: `kind` narrows it — a voice message must name an `audio` item on its
   * conversation, never a photo that happens to hang off the same thread.
   */
  mediaIdsFor(ownerType: MediaOwnerType, ownerId: string, kind?: MediaKind): Promise<string[]>;
}
