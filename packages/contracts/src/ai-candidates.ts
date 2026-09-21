/**
 * Tags, and the thing a tag stands for (P84a, generalised at P84b).
 *
 * Its own leaf module for a reason that cost a full test run to find: three
 * feature files need these, `search.ts` needs one of the bounds they carry,
 * and `event-ai.ts` — where they started — imports `cost-share.js`. Importing
 * them from `search.ts` therefore pulled the cost-share graph into the middle
 * of the barrel's evaluation order, and a schema read before its own module
 * had finished initialising is `undefined.nullable()`. A module with no
 * imports of its own cannot do that to anybody.
 *
 * ## Why tags at all
 *
 * A model is offered a numbered list and asked to answer with the numbers. An
 * id is thirty-six characters it has to reproduce exactly to be understood, and
 * one mistyped character is an unresolvable answer; `parseRagAnswer` learned
 * that at P83a. The stronger reason is that an **invented** venue, product or
 * dish reads exactly like a real one — the reader finds out by clicking, or by
 * ordering it — so every parser in this family resolves what came back against
 * the candidates that went out, and drops whatever does not.
 */

/**
 * One thing a model may pick, and what it stands for.
 *
 * The `QaGroundingSource` shape, generalised: a tag the model can copy without
 * getting it wrong, beside the value the caller will actually use.
 */
export interface AiCandidate<T> {
  readonly tag: string;
  readonly value: T;
}

/** The tag a party carries. The organizer's is a word; a guest's is `G<n>`. */
export function partyTag(index: number): string {
  return `G${index + 1}`;
}

/** `V<n>` for a venue, `P<n>` for a product — the tags the prompt renders. */
export function venueTag(index: number): string {
  return `V${index + 1}`;
}
export function productTag(index: number): string {
  return `P${index + 1}`;
}

/** `R<n>` for a review (P84b), beside `Q&A`'s own `R1`…/`A1`…/`L1`. */
export function reviewTag(index: number): string {
  return `R${index + 1}`;
}

/** The single tag a listing's own words are offered under (P84b). */
export const LISTING_TAG = 'L1';

/**
 * `I<n>` for an image (P84c).
 *
 * Its own letter rather than `productTag`'s `P`, although the two never appear
 * in one prompt: a reader of `ai_prompts` sees only the rendered template, and
 * `P1` meaning "the first product" in one row and "the first photo" in another
 * is the kind of overload that survives right up until somebody copies half a
 * template.
 *
 * It is also the **only** identity a vision call's images have.
 * `AiVisionImage` carries no tag, because the images travel as an ordered array
 * and a second copy of the numbering on the wire would be a second place for
 * the two to disagree — so the prompt says "the images below are, in order,
 * I1…In" and the caller passes them in that order.
 */
export function imageTag(index: number): string {
  return `I${index + 1}`;
}

/** How long a model's one-line reason may be before it is refused. */
export const AI_REASON_MAX = 280;
