/**
 * "Has a **different account** already uploaded this picture?" — the one
 * question the `stolen_photo` detector asks (`MED-1`, `TS-3`; P85a).
 *
 * A port rather than `MediaStore` itself, for `RejectedHashLookup`'s reason and
 * with the same shape: a pipeline that could query `media` freely would end up
 * deciding from the uploader's history — how many items they have, how old the
 * account is — which is a product rule nobody has written, and which would make
 * the same photograph acceptable from one person and not another.
 *
 * ## Why the answer is a boolean and not the matching row
 *
 * The detector has no use for *which* item matched, and a moderator gets a far
 * better answer from the case than from an id the pipeline copied into a
 * signal. Handing back the owner would also make this a way to ask "who else
 * has this picture?", which is a disclosure about a third party that nobody
 * asked for — a stranger's account id has no business being derivable from an
 * upload. The signal says the picture is not new. The investigation is a
 * person's.
 */

/** Equality only. Near-duplicate search is not built; see the migration. */
export interface PerceptualMatchLookup {
  /**
   * Whether any item **not** owned by `(ownerType, ownerId)` carries this exact
   * perceptual hash.
   *
   * Excludes rejected items: content moderation has removed must not become an
   * accusation against the next person to upload something like it.
   *
   * Scoped to the owner rather than to the uploader on purpose — a business's
   * own photograph re-used on its own second listing is the same owner's
   * picture, and re-posting your own work is not the thing being detected.
   */
  hasForeignMatch(perceptualHash: string, ownerType: string, ownerId: string): Promise<boolean>;
}

export const PERCEPTUAL_MATCH_LOOKUP = Symbol('PERCEPTUAL_MATCH_LOOKUP');
