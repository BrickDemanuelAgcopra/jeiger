/**
 * What a model is allowed to answer when **nobody asked it anything** (P84b ·
 * `AI-1`, `BIZ-6`, `INB-1`; feature map §5, §9, §24, §33; ADR-097).
 *
 * P84a's three features are a person waiting on a form. These five are not:
 * a business summary, its review highlights, its Popular Offerings, the AI
 * snippet on a result card and a lead's summary in the business inbox are all
 * text that is **already there** when somebody opens a page. So every one of
 * them is computed by a job, stored in a column and read back — which is what
 * makes `ai.timeout_ms`'s sixty-second default appropriate for the first time,
 * and what finally answers PRD §12 q112's "where does the result go and who is
 * told": into a column, and nobody.
 *
 * ## One call, three readings
 *
 * The digest is **one** prompt producing a summary, the highlights and the
 * offerings together, not three. Two reasons, and the second is the one that
 * matters: three calls cost three times as much for grounding that overlaps
 * almost completely, and three calls can **disagree** — a summary saying a
 * place is known for its tacos beside a Popular Offerings list of pizzas is a
 * page that reads as broken, and no amount of prompt care makes two
 * independent calls agree.
 *
 * ## Nothing it names is invented
 *
 * P84a's rule, and this is where it earns the most: these texts sit on a
 * public business page and on every result card, where **an invented dish
 * reads exactly like a real one** and is found out by ordering it. So an
 * offering is a **tag** the model picks from the business's own products
 * (`P1`…), a highlight cites the **review** it came from (`R1`…), and the
 * summary must cite at least one supplied source. Anything naming a tag that
 * was not offered is dropped; a digest with nothing left is not stored.
 *
 * The lead summary is the exception and says so: it is free prose, because
 * there is nothing to pick from. What makes that safe is that it sits **beside
 * its source** — the project it summarises is on the same screen, one click
 * away — so it is a reading aid rather than a claim, and it is bounded,
 * parsed from JSON rather than accepted as prose, and never shown to the
 * consumer who wrote the project.
 */

import { z } from 'zod';

import { AI_REASON_MAX, LISTING_TAG, type AiCandidate } from './ai-candidates.js';
import { IdSchema, IsoDateTimeSchema } from './primitives.js';

/*
 * ---------------------------------------------------------------------------
 * Bounds
 * ---------------------------------------------------------------------------
 *
 * Constants rather than config rows, for `GIFT_SUGGESTION_MAX`'s reason: they
 * are the *shape* three surfaces render, and a card built for five phrases
 * that receives nine is a broken card in every client at once. What an
 * operator tunes is the grounding and the refresh rule, both of which are
 * config.
 */

/** A summary is a paragraph, not an essay: it goes above the fold on a card. */
export const BUSINESS_SUMMARY_MAX = 480;
/** One highlight is a phrase — "the sourdough", not a review. */
export const BUSINESS_HIGHLIGHT_MAX = 120;
export const BUSINESS_HIGHLIGHT_COUNT = 5;
export const BUSINESS_OFFERING_COUNT = 5;
/** A lead summary is what a busy tradesperson reads before deciding to quote. */
export const LEAD_SUMMARY_MAX = 400;

/*
 * ---------------------------------------------------------------------------
 * The business digest
 * ---------------------------------------------------------------------------
 */

/** One phrase readers keep using, and the review it was taken from. */
export const BusinessHighlightSchema = z
  .object({
    text: z.string().min(1).max(BUSINESS_HIGHLIGHT_MAX),
    /** Always a real review: an uncitable highlight is dropped, never stored. */
    reviewId: IdSchema,
  })
  .strict();
export type BusinessHighlight = z.infer<typeof BusinessHighlightSchema>;

/** One of the business's own products that readers keep mentioning. */
export const BusinessOfferingSchema = z
  .object({
    productId: IdSchema,
    name: z.string().min(1),
    why: z.string().min(1).max(AI_REASON_MAX),
  })
  .strict();
export type BusinessOffering = z.infer<typeof BusinessOfferingSchema>;

/**
 * What a business page and a result card read.
 *
 * `summary` is nullable and the two arrays may be empty, because the three
 * parts fail independently: a model that wrote a good summary and cited no
 * review for any highlight produced a good summary. What cannot happen is all
 * three empty — that digest is never written.
 */
export const BusinessDigestSchema = z
  .object({
    summary: z.string().min(1).max(BUSINESS_SUMMARY_MAX).nullable(),
    highlights: z.array(BusinessHighlightSchema).max(BUSINESS_HIGHLIGHT_COUNT),
    offerings: z.array(BusinessOfferingSchema).max(BUSINESS_OFFERING_COUNT),
    /** When the model wrote it. A page says "summarised from N reviews", not "live". */
    generatedAt: IsoDateTimeSchema,
  })
  .strict();
export type BusinessDigest = z.infer<typeof BusinessDigestSchema>;

/** What a candidate product stands for once its tag resolves. */
export interface DigestCandidateProduct {
  readonly productId: string;
  readonly name: string;
}

/** Everything the model was shown, by the tag it was asked to answer with. */
export interface BusinessDigestCandidates {
  /** Whether the listing's own words were supplied under {@link LISTING_TAG}. */
  readonly listing: boolean;
  /** `R1`… → the review id each excerpt came from. */
  readonly reviews: readonly AiCandidate<string>[];
  /** `P1`… → one of this business's own products. */
  readonly products: readonly AiCandidate<DigestCandidateProduct>[];
}

/** What the model is asked to return. Non-strict at every level: a model adds fields. */
const DigestOutputSchema = z.object({
  summary: z.string().optional(),
  summaryCitations: z.array(z.string()).optional(),
  highlights: z.array(z.object({ text: z.string(), source: z.string() })).optional(),
  offerings: z.array(z.object({ product: z.string(), why: z.string() })).optional(),
});

/**
 * Turn a completion into a digest, or into `null`.
 *
 * `null` for text that is not JSON, JSON of the wrong shape, and — the case
 * this function exists for — an answer left with **nothing that resolves**.
 * Each part is checked separately and a failing part is dropped rather than
 * failing the whole:
 *
 * * a **summary** must cite at least one tag that was supplied. A summary of a
 *   business the model was shown nothing about is a summary of its training
 *   data.
 * * a **highlight** must name a **review** tag. It is a review highlight; the
 *   listing's own copy citing itself is the business's marketing, which the
 *   page already renders above it.
 * * an **offering** must name a product tag that was offered, so a card can
 *   never advertise a dish this kitchen does not serve.
 *
 * `generatedAt` is the caller's, not the model's: a model asked for a
 * timestamp will happily write one.
 */
export function parseBusinessDigest(
  text: string,
  candidates: BusinessDigestCandidates,
  generatedAt: Date,
): BusinessDigest | null {
  const json = extractJson(text);
  if (json === null) return null;

  const parsed = DigestOutputSchema.safeParse(json);
  if (!parsed.success) return null;

  const reviews = byTag(candidates.reviews);
  const products = byTag(candidates.products);
  const everySource = new Set<string>(reviews.keys());
  if (candidates.listing) everySource.add(LISTING_TAG);

  const summary = summaryOf(parsed.data, everySource);
  const highlights = highlightsOf(parsed.data.highlights ?? [], reviews);
  const offerings = offeringsOf(parsed.data.offerings ?? [], products);

  if (summary === null && highlights.length === 0 && offerings.length === 0) return null;
  return { summary, highlights, offerings, generatedAt: generatedAt.toISOString() };
}

function summaryOf(
  data: z.infer<typeof DigestOutputSchema>,
  everySource: ReadonlySet<string>,
): string | null {
  const summary = (data.summary ?? '').replaceAll(/\s+/gu, ' ').trim();
  // Never truncated: a paragraph cut mid-sentence goes out under the model's
  // name, and the limit is one the prompt is told (P84a's rule).
  if (summary.length === 0 || summary.length > BUSINESS_SUMMARY_MAX) return null;

  const cited = (data.summaryCitations ?? []).some((raw) =>
    everySource.has(raw.trim().toUpperCase()),
  );
  return cited ? summary : null;
}

function highlightsOf(
  rows: readonly { text: string; source: string }[],
  reviews: ReadonlyMap<string, string>,
): BusinessHighlight[] {
  const seenTags = new Set<string>();
  const seenText = new Set<string>();
  const highlights: BusinessHighlight[] = [];

  for (const row of rows) {
    const tag = row.source.trim().toUpperCase();
    const reviewId = reviews.get(tag);
    if (reviewId === undefined || seenTags.has(tag)) continue;

    const phrase = row.text.replaceAll(/\s+/gu, ' ').trim();
    if (phrase.length === 0 || phrase.length > BUSINESS_HIGHLIGHT_MAX) continue;
    const normalised = phrase.toLowerCase();
    if (seenText.has(normalised)) continue;

    seenTags.add(tag);
    seenText.add(normalised);
    highlights.push({ text: phrase, reviewId });
    if (highlights.length >= BUSINESS_HIGHLIGHT_COUNT) break;
  }

  return highlights;
}

function offeringsOf(
  rows: readonly { product: string; why: string }[],
  products: ReadonlyMap<string, DigestCandidateProduct>,
): BusinessOffering[] {
  const seen = new Set<string>();
  const offerings: BusinessOffering[] = [];

  for (const row of rows) {
    const tag = row.product.trim().toUpperCase();
    const product = products.get(tag);
    if (product === undefined || seen.has(tag)) continue;

    const why = row.why.replaceAll(/\s+/gu, ' ').trim();
    if (why.length === 0 || why.length > AI_REASON_MAX) continue;

    seen.add(tag);
    // The **name is the platform's**, never the model's: a model that renames
    // "Margherita" to "classic margherita pizza" would put a name on a card
    // that no search, no menu and no order confirmation agrees with.
    offerings.push({ productId: product.productId, name: product.name, why });
    if (offerings.length >= BUSINESS_OFFERING_COUNT) break;
  }

  return offerings;
}

/*
 * ---------------------------------------------------------------------------
 * When a digest is rebuilt, and when it is taken down
 * ---------------------------------------------------------------------------
 */

/** `business.ai_digest_refresh` — the three numbers that decide. */
export interface BusinessDigestRefreshRules {
  /** Below this many reviews there is nothing worth summarising. */
  readonly minReviews: number;
  /** A digest is never rebuilt more often than this. The cost lever. */
  readonly minIntervalHours: number;
  /** How many reviews must have arrived or gone since the last build. */
  readonly reviewDelta: number;
}

/**
 * `withdraw` is the half that is easy to forget.
 *
 * A business that had twelve reviews and now has two — moderation removed ten,
 * or an erasure took their authors — must not keep a paragraph summarising
 * what people said, because the text outlives its sources and there is no
 * longer anything to check it against. `review.min_reviews_for_display` hides
 * the *rating* in that situation for the same reason; this hides the prose.
 */
export type BusinessDigestAction = 'generate' | 'keep' | 'withdraw';

/** What the job should do about one business, given what it has and what it sees. */
export function businessDigestAction(
  current: { readonly generatedAt: Date; readonly sourceReviewCount: number } | null,
  reviewCount: number,
  rules: BusinessDigestRefreshRules,
  now: Date,
): BusinessDigestAction {
  if (reviewCount < rules.minReviews) return current === null ? 'keep' : 'withdraw';
  if (current === null) return 'generate';

  const hours = (now.getTime() - current.generatedAt.getTime()) / 3_600_000;
  if (hours < rules.minIntervalHours) return 'keep';

  return Math.abs(reviewCount - current.sourceReviewCount) >= rules.reviewDelta
    ? 'generate'
    : 'keep';
}

/*
 * ---------------------------------------------------------------------------
 * The lead summary
 * ---------------------------------------------------------------------------
 */

const LeadSummaryOutputSchema = z.object({ summary: z.string() });

/**
 * Turn a completion into `conversations.ai_summary`, or into `null`.
 *
 * Asked for as JSON rather than accepted as prose, so "Sure! Here is a summary
 * of the project:" is a refusal rather than the first line of the inbox.
 * Never truncated, for the reason nothing else here is.
 */
export function parseLeadSummary(text: string): string | null {
  const json = extractJson(text);
  if (json === null) return null;

  const parsed = LeadSummaryOutputSchema.safeParse(json);
  if (!parsed.success) return null;

  const summary = parsed.data.summary.replaceAll(/\s+/gu, ' ').trim();
  if (summary.length === 0 || summary.length > LEAD_SUMMARY_MAX) return null;
  return summary;
}

/*
 * ---------------------------------------------------------------------------
 * Shared
 * ---------------------------------------------------------------------------
 */

function extractJson(text: string): unknown {
  try {
    const start = text.indexOf('{');
    const end = text.lastIndexOf('}');
    if (start < 0 || end < start) return null;
    return JSON.parse(text.slice(start, end + 1));
  } catch {
    return null;
  }
}

function byTag<T>(candidates: readonly AiCandidate<T>[]): Map<string, T> {
  return new Map(
    candidates.map((candidate) => [candidate.tag.trim().toUpperCase(), candidate.value]),
  );
}
