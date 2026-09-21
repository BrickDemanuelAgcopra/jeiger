/**
 * What a model is allowed to answer when asked "what should I give this
 * person?" (P84a · `AI-1`, `HOME-5`; feature map §33's "New:" row; ADR-096).
 *
 * ## It picks from a list, and the list is the privacy boundary
 *
 * The model is shown products the platform already offers the *sender*, tagged
 * `P1`…`Pn`, and whatever is **publicly** readable about the recipient — their
 * public wishlist and the profile answers `PROFILE_ATTRIBUTES` calls public.
 * It never sees a private collection, a hidden attribute, an address or a
 * name it could search for; ADR-034 §9 already guarantees none of the text is
 * logged.
 *
 * So `parseGiftSuggestions` resolves what comes back against the candidates
 * that were offered: a product the model names that was not on the list is
 * dropped, exactly as `parseRagAnswer` drops an invented citation. A
 * suggestion with nothing left is `available: false` — not an empty list, and
 * certainly not a fallback drawn from what the *sender* likes, which would be
 * a recommendation wearing a suggestion's clothes.
 *
 * ## Every failure is one failure
 *
 * `available: false` covers AI switched off, no registered prompt, a refusal,
 * a timeout, prose instead of JSON, nothing public to ground on, and every
 * candidate invented. The `QaAiAnswer` posture: none of them is a thing the
 * sender could do differently, and a client renders the shelf or does not.
 */

import { z } from 'zod';

import { AI_REASON_MAX, type AiCandidate } from './ai-candidates.js';
import { IdSchema } from './primitives.js';

/** One suggestion, resolved to a product the sender can actually gift. */
export const GiftSuggestionSchema = z
  .object({
    productId: IdSchema,
    productName: z.string().min(1),
    businessId: IdSchema,
    businessName: z.string().min(1),
    /** One line, in the model's words, about why this one. */
    why: z.string().min(1).max(AI_REASON_MAX),
  })
  .strict();
export type GiftSuggestion = z.infer<typeof GiftSuggestionSchema>;

/** What `GET /gifts/suggestions` answers. */
export const GiftSuggestionsSchema = z
  .object({
    available: z.boolean(),
    items: z.array(GiftSuggestionSchema).max(10),
  })
  .strict();
export type GiftSuggestions = z.infer<typeof GiftSuggestionsSchema>;

/** Every refusal answers with this. */
export const GIFT_SUGGESTIONS_UNAVAILABLE: GiftSuggestions = { available: false, items: [] };

/** Most suggestions a model's answer may survive into. */
export const GIFT_SUGGESTION_MAX = 10;

/** What a candidate product stands for once its tag resolves. */
export interface GiftCandidateProduct {
  readonly productId: string;
  readonly productName: string;
  readonly businessId: string;
  readonly businessName: string;
}

/** What the model is asked to return. Non-strict: a model adds fields. */
const SuggestionsOutputSchema = z.object({
  suggestions: z.array(z.object({ product: z.string(), why: z.string() })),
});

/**
 * Turn a completion into suggestions, or into `null`.
 *
 * `null` for text that is not JSON, JSON of the wrong shape, and an answer
 * every one of whose products was invented. An unknown tag among known ones is
 * dropped rather than failing the answer — a model that found three real
 * products and imagined a fourth did find three real products.
 *
 * The model's order is kept. It was asked to rank, and re-sorting its answer
 * by anything the platform knows would be the platform's ranking presented as
 * the model's.
 */
export function parseGiftSuggestions(
  text: string,
  candidates: readonly AiCandidate<GiftCandidateProduct>[],
): GiftSuggestion[] | null {
  let json: unknown;
  try {
    const start = text.indexOf('{');
    const end = text.lastIndexOf('}');
    if (start < 0 || end < start) return null;
    json = JSON.parse(text.slice(start, end + 1));
  } catch {
    return null;
  }

  const parsed = SuggestionsOutputSchema.safeParse(json);
  if (!parsed.success) return null;

  const lookup = new Map(
    candidates.map((candidate) => [candidate.tag.trim().toUpperCase(), candidate.value]),
  );
  const seen = new Set<string>();
  const items: GiftSuggestion[] = [];

  for (const row of parsed.data.suggestions) {
    const tag = row.product.trim().toUpperCase();
    const product = lookup.get(tag);
    if (product === undefined || seen.has(tag)) continue;

    const why = row.why.trim();
    // A bare product name is not a suggestion: the sender has no way to weigh
    // it, which is the whole of what §33 sells here.
    if (why.length === 0 || why.length > AI_REASON_MAX) continue;

    seen.add(tag);
    items.push({ ...product, why });
    if (items.length >= GIFT_SUGGESTION_MAX) break;
  }

  return items.length === 0 ? null : items;
}
