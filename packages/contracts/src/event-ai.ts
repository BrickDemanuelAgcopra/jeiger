/**
 * What a model is allowed to answer about an event, and what is done with it
 * (P84a · `AI-1`, `EVT-3` "AI generation"; feature map §11, §33; ADR-096).
 *
 * Two features, one rule. `EVT-3`'s **draft** turns a sentence into a title and
 * a description; §33's **planner** suggests a venue, theme products and a cost
 * split. Both hand a model some text and get text back, so both need the same
 * thing: a function that turns an untrusted completion into either a typed
 * value every part of which the caller supplied, or `null`.
 *
 * ## A model picks by tag; it never names a thing
 *
 * `parseEventPlan` is given the candidates it offered the model — `V1`…`Vn`,
 * `P1`…`Pn`, `organizer`/`G1`…`Gn` — and resolves the answer against them. A
 * venue or product it names that was **not** offered is dropped, and a plan
 * with nothing left is `null`.
 *
 * The tags are short on purpose. An id is thirty-six characters a model has to
 * reproduce exactly to be understood, and one mistyped character is an
 * unresolvable suggestion; `parseRagAnswer` learned this at P83a. The stronger
 * reason is that an *invented* venue reads exactly like a real one — the
 * organizer would see a plausible restaurant with no row behind it, and find
 * out by clicking.
 *
 * ## The split is arithmetic, not a model output
 *
 * A proposed set of percentages is checked with `previewCustomShareErrors` —
 * the **same** function the cost-share form and the apportionment engine use,
 * so "what the planner may suggest" and "what the server will accept" cannot
 * drift. It is never snapped to the nearest legal step: a 33/67 quietly
 * rounded to 30/70 is a different answer from the one the model gave, offered
 * under the model's name.
 *
 * A split whose party tags do not all resolve is dropped **whole** rather than
 * partially, because a split missing a party is not a smaller split — it is a
 * set of percentages that no longer adds up to anybody's hundred.
 *
 * ## The suggestion is a suggestion
 *
 * Nothing here writes. The organizer applies a venue through
 * `PATCH /events/:id`, products through the theme routes and a split through
 * `PUT /events/:id/cost-share`, each of which keeps its own row lock, its own
 * `can()` check and its own refusal. A planner that wrote would be a second
 * path into those rules.
 */

import { z } from 'zod';

import {
  CostShareInputSchema,
  previewCustomShareErrors,
  type CostShareInput,
  type CostShareParty,
} from './cost-share.js';
import { IdSchema } from './primitives.js';

/*
 * ---------------------------------------------------------------------------
 * Candidates and tags
 * ---------------------------------------------------------------------------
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

/** How long a model's one-line reason may be before it is refused. */
export const AI_REASON_MAX = 280;

/*
 * ---------------------------------------------------------------------------
 * `EVT-3` — the drafted event
 * ---------------------------------------------------------------------------
 */

/** What the drafter answers: exactly the two fields the form is filled from. */
export const EventAiDraftSchema = z
  .object({
    title: z.string().min(1),
    description: z.string().min(1),
  })
  .strict();
export type EventAiDraft = z.infer<typeof EventAiDraftSchema>;

/** What the model is asked to return. Non-strict: a model adds fields. */
const DraftOutputSchema = z.object({
  title: z.string(),
  description: z.string(),
});

/**
 * Turn a completion into a draft, or into `null`.
 *
 * `null` for text that is not JSON, JSON of the wrong shape, an empty field,
 * **and a field longer than the limits this deployment saves** — because the
 * limits are `event.title_max_length` and `event.description_max_length`,
 * which an administrator may set well below the wire ceiling, and a form
 * filled with text the save route will refuse is a 400 the organizer did not
 * cause (P83d's rule about a limit below the ceiling, in the other direction).
 *
 * Nothing is truncated. A description cut at the limit ends mid-sentence under
 * the model's name, and the caller's refusal hands the organizer's quota back.
 */
export function parseEventDraft(
  text: string,
  limits: { readonly title: number; readonly description: number },
): EventAiDraft | null {
  const json = readJson(text);
  if (json === null) return null;

  const parsed = DraftOutputSchema.safeParse(json);
  if (!parsed.success) return null;

  const title = parsed.data.title.trim();
  const description = parsed.data.description.trim();
  if (title.length === 0 || description.length === 0) return null;
  if (title.length > limits.title || description.length > limits.description) return null;

  return { title, description };
}

/*
 * ---------------------------------------------------------------------------
 * §33 — the planner
 * ---------------------------------------------------------------------------
 */

/** A venue the planner suggests, resolved to a real listing. */
export const EventPlanVenueSchema = z
  .object({
    businessId: IdSchema,
    name: z.string().min(1),
    why: z.string().min(1).max(AI_REASON_MAX),
  })
  .strict();
export type EventPlanVenue = z.infer<typeof EventPlanVenueSchema>;

/** A theme product the planner suggests, resolved to a real product. */
export const EventPlanProductSchema = z
  .object({
    productId: IdSchema,
    name: z.string().min(1),
    why: z.string().min(1).max(AI_REASON_MAX),
  })
  .strict();
export type EventPlanProduct = z.infer<typeof EventPlanProductSchema>;

/**
 * A cost split the planner suggests — in exactly the shape
 * `PUT /events/:id/cost-share` takes, so applying it is a copy rather than a
 * translation.
 */
export const EventPlanSplitSchema = z
  .object({
    shares: z.array(CostShareInputSchema).min(1).max(101),
    why: z.string().min(1).max(AI_REASON_MAX),
  })
  .strict();
export type EventPlanSplit = z.infer<typeof EventPlanSplitSchema>;

/**
 * The plan itself. Each section is independently `null`/empty: a model that
 * found a venue but no sensible split has still helped, and hiding the venue
 * because the split failed would throw away the part that worked.
 */
export const EventPlanSuggestionSchema = z
  .object({
    venue: EventPlanVenueSchema.nullable(),
    products: z.array(EventPlanProductSchema).max(20),
    split: EventPlanSplitSchema.nullable(),
  })
  .strict();
export type EventPlanSuggestion = z.infer<typeof EventPlanSuggestionSchema>;

/*
 * There is no `{ available, plan }` wrapper, and its absence is the quota.
 *
 * `QaAiAnswer`'s shape — collapse every failure into one `available: false` —
 * is right when a refusal costs the reader nothing. Both event features are
 * gated `event.ai_generate`, which §29 sells as a **quota**, so `RequiresGuard`
 * has already spent one of the organizer's monthly generations by the time a
 * model is asked; `EntitlementInterceptor` hands it back only when the handler
 * **throws**. A 200 saying "no plan available" would charge somebody a
 * generation for nothing. So both routes throw (503 `ai_unavailable`), and
 * gift suggestions — gated by the boolean `gift.send`, which consumes nothing
 * — keep the `available: false` shape. ADR-096.
 */

/** What the model is asked to return. Non-strict: a model adds fields. */
const PlanOutputSchema = z.object({
  venue: z.string().nullish(),
  venueWhy: z.string().nullish(),
  products: z.array(z.string()).nullish(),
  productsWhy: z.string().nullish(),
  split: z.array(z.object({ party: z.string(), pct: z.number() })).nullish(),
  splitWhy: z.string().nullish(),
});

/** What `parseEventPlan` was offered, so it can resolve what came back. */
export interface EventPlanCandidates {
  readonly venues: readonly AiCandidate<{ readonly id: string; readonly name: string }>[];
  readonly products: readonly AiCandidate<{ readonly id: string; readonly name: string }>[];
  /** `organizer` plus one per participant, in the order the prompt listed them. */
  readonly parties: readonly AiCandidate<CostShareParty>[];
}

/**
 * Turn a completion into a plan, or into `null`.
 *
 * Every rule in the header is applied here, in this order: read the JSON, drop
 * what was not offered, validate the split with the cost-share form's own
 * checker, and refuse a plan with nothing left in it.
 */
export function parseEventPlan(
  text: string,
  candidates: EventPlanCandidates,
  pctSteps: readonly number[],
): EventPlanSuggestion | null {
  const json = readJson(text);
  if (json === null) return null;

  const parsed = PlanOutputSchema.safeParse(json);
  if (!parsed.success) return null;

  const venue = resolveVenue(parsed.data, candidates.venues);
  const products = resolveProducts(parsed.data, candidates.products);
  const split = resolveSplit(parsed.data, candidates.parties, pctSteps);

  if (venue === null && products.length === 0 && split === null) return null;
  return { venue, products, split };
}

function resolveVenue(
  output: z.infer<typeof PlanOutputSchema>,
  offered: EventPlanCandidates['venues'],
): EventPlanVenue | null {
  const why = reason(output.venueWhy);
  if (output.venue == null || why === null) return null;

  const match = byTag(offered).get(normalise(output.venue));
  if (match === undefined) return null;
  return { businessId: match.id, name: match.name, why };
}

function resolveProducts(
  output: z.infer<typeof PlanOutputSchema>,
  offered: EventPlanCandidates['products'],
): EventPlanProduct[] {
  const why = reason(output.productsWhy);
  if (output.products == null || why === null) return [];

  const lookup = byTag(offered);
  const seen = new Set<string>();
  const picked: EventPlanProduct[] = [];
  for (const raw of output.products) {
    const tag = normalise(raw);
    const match = lookup.get(tag);
    // Unknown tags are dropped rather than failing the list — a model that
    // named two real products and one it invented did find two real products.
    if (match === undefined || seen.has(tag)) continue;
    seen.add(tag);
    picked.push({ productId: match.id, name: match.name, why });
    if (picked.length >= 20) break;
  }
  return picked;
}

/**
 * The split, dropped **whole** on any failure.
 *
 * Unlike the product list, a partial split is not a smaller version of the
 * same suggestion: remove one party and the remaining percentages no longer
 * add up to a hundred of anything. So an unresolvable party tag, a duplicate,
 * a non-integer percentage or anything `previewCustomShareErrors` refuses
 * takes the section with it.
 */
function resolveSplit(
  output: z.infer<typeof PlanOutputSchema>,
  parties: EventPlanCandidates['parties'],
  pctSteps: readonly number[],
): EventPlanSplit | null {
  const why = reason(output.splitWhy);
  if (output.split == null || output.split.length === 0 || why === null) return null;

  const lookup = byTag(parties);
  const seen = new Set<string>();
  const shares: CostShareInput[] = [];
  for (const row of output.split) {
    const tag = normalise(row.party);
    const party = lookup.get(tag);
    if (party === undefined || seen.has(tag)) return null;
    if (!Number.isInteger(row.pct) || row.pct < 0 || row.pct > 100) return null;
    seen.add(tag);
    shares.push({ party, pct: row.pct });
  }

  // A split that names only some of the party is not a split of the bill.
  if (shares.length !== parties.length) return null;

  // The cost-share form's own checker — `not_in_steps` and `sum_not_100` in
  // one place, so the planner cannot suggest what the save route refuses.
  if (previewCustomShareErrors(shares, pctSteps).length > 0) return null;

  return { shares, why };
}

/*
 * ---------------------------------------------------------------------------
 * Shared
 * ---------------------------------------------------------------------------
 */

/** The first `{`…`}` in a completion, parsed, or `null`. The RAG recipe. */
function readJson(text: string): unknown {
  try {
    const start = text.indexOf('{');
    const end = text.lastIndexOf('}');
    if (start < 0 || end < start) return null;
    return JSON.parse(text.slice(start, end + 1));
  } catch {
    return null;
  }
}

/**
 * A model's one-line reason, or `null`.
 *
 * `null` takes its whole section with it: a suggestion with no reason is a
 * bare name the organizer has no way to weigh, which is the opposite of what
 * §33 sells ("suggest venue/products/cost split").
 */
function reason(value: string | null | undefined): string | null {
  if (value == null) return null;
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > AI_REASON_MAX) return null;
  return trimmed;
}

function normalise(tag: string): string {
  return tag.trim().toUpperCase();
}

function byTag<T>(candidates: readonly AiCandidate<T>[]): Map<string, T> {
  return new Map(candidates.map((candidate) => [normalise(candidate.tag), candidate.value]));
}
