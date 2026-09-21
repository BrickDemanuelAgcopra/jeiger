/**
 * `REVIEW_EXCERPTS` — the public words of an entity's reviews, for a module
 * that has to ground a model on them (P84b · `AI-1`, `BIZ-6`; ADR-097).
 *
 * A **second** narrow port rather than three methods added to
 * `REVIEW_AGGREGATE_LOOKUP`, whose header says in as many words what it will
 * not answer: *"no review text, no author, no way to write"*. Widening it so
 * one more consumer could reuse it would hand every module that wants a rating
 * the prose as well. Two ports, each named for what its consumer asks — the
 * `BUSINESS_QA` / `SERVICE_PROVIDERS` arrangement, one module along.
 *
 * ## What it will not answer
 *
 * No author, in any form. Not a user id, not a display name, not an avatar,
 * not the rating the person gave. A digest is about a **business**, and a
 * model shown who said what would sooner or later write a summary that quotes
 * somebody — which is an attribution the reviewer never agreed to, on a page
 * they cannot edit.
 *
 * The `reviewId` is here and is the whole point: a generated highlight is
 * trustworthy only if a reader can be shown the review it came from, and an
 * uncitable highlight reads exactly like an invented one.
 *
 * ## Published text only
 *
 * The same rows a visitor sees on the page, in the same order the page shows
 * them, with an empty review left out — a model cannot highlight a rating.
 * Anything hidden by moderation is hidden here, because a digest is published
 * and would otherwise republish what a moderator took down.
 */

export const REVIEW_EXCERPTS = Symbol.for('jeiger:content:review-excerpts');

/** What may be said about one review: its words, and which review they are. */
export interface ReviewExcerpt {
  readonly reviewId: string;
  /** Never empty — a review with no text is not returned at all. */
  readonly text: string;
}

export interface ReviewExcerptsPort {
  /**
   * One entity's published reviews with text, most helpful first, capped.
   *
   * The same order the page renders, so the grounding a model is shown is the
   * grounding a reader would have read first. Throws on an unreadable store
   * rather than answering an empty list: a digest built from a hollow read
   * would be a summary of nothing, written with the confidence of a summary of
   * everything (P65's rule).
   */
  excerptsFor(
    entityType: 'business',
    entityId: string,
    limit: number,
  ): Promise<readonly ReviewExcerpt[]>;
}
