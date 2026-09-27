/**
 * Business Q&A and its AI RAG answer — `QA-1` (P83a · TASK-083a; feature map
 * §20 "Ask the Community / Business Q&A"; PDD §4, which files `QA-*` under the
 * **content** module beside reviews).
 *
 * Feature map §20 is two rows. The first names the capability — "ask/answer
 * question, multiple answers, helpful votes, follow question, new-answer
 * notifications, report Q/A, owner indicator" — and gives the Super Admin
 * "Enable by category, permissions, limits, voting, templates, moderation,
 * role labeling". The second is "AI business Q&A (RAG over business data &
 * reviews)" with "RAG settings". Neither states a number, so every limit is a
 * config row and every rule no document states is a PRD §12 question (q556
 * onward).
 *
 * ## What is reused rather than restated
 *
 * A question and an answer are **community posts**, so the status vocabulary,
 * the tombstone rule, the report shape and the moderation shape all come from
 * {@link ./event-comments.js} — the file P50 wrote for exactly this reason:
 * *"two moderators reading two queues should not meet two spellings of
 * 'removed'"*. A third surface with a fourth spelling would be worse still.
 * `visibleBody` in particular is imported, not re-implemented: a removed
 * answer has no text on every surface or on none.
 *
 * ## What is here because it is a *rule* rather than a shape
 *
 * - **{@link qaCategoryAllows}** — §20's "Enable by category". It is not
 *   `TAX-4`'s: `CATEGORY_ELIGIBILITY_KEYS` is a closed narrowing of the five
 *   capabilities `TAX-4` names and its header refuses a rule naming any other
 *   key, while §29's entitlement matrix sells no Q&A tier at all — so a new
 *   feature key would refuse every account at `can()`'s `plan` step rather than
 *   gate anything. Q&A therefore owns its rule, and it deliberately reads the
 *   same way `evaluateCategoryEligibility` does, so an operator who has learnt
 *   one has learnt both. PRD §12 q557.
 * - **{@link parseRagAnswer}** — the model's answer is untrusted text, and
 *   "cites sources" has to be a property something can check. This turns a
 *   completion into either a grounded answer whose every citation resolves to
 *   a source that was actually supplied, or `null`. The
 *   `parseAiServiceSuggestions` / `parseAiWaitEstimate` pattern.
 * - **{@link compareQaAnswers}** — one spelling of "most helpful first, then
 *   most recent". The store orders by it and the presenter re-applies it; two
 *   spellings would put an answer in a different place depending on which page
 *   it arrived on.
 */

import { z } from 'zod';

import {
  CommunityAuthorSchema,
  CommunityPostStatusSchema,
  COMMUNITY_BODY_CEILING,
} from './event-comments.js';
import { IdSchema, IsoDateTimeSchema } from './primitives.js';

/*
 * ---------------------------------------------------------------------------
 * Paths
 * ---------------------------------------------------------------------------
 */

/**
 * Where a question lives on the web.
 *
 * Relative on purpose, and a **literal path with the ids interpolated** rather
 * than a `{{qaUrl}}` variable holding a whole URL: `DeepLinkTemplateSchema`
 * reads the latter as no link at all, which is what PRD §12 q541 found sixty-
 * eight seeded rows getting wrong. The template form below is what the seeded
 * `deep_link_tpl` carries and this is the same path with real values in it, so
 * the copy, the web route and the mobile deep link cannot drift — P81b's rule.
 *
 * `apps/web`'s business page is `/biz/[slug]`; the Q&A section hangs off it and
 * is TASK-083d's to build.
 */
export function businessQaPath(businessSlug: string): string {
  return `/biz/${encodeURIComponent(businessSlug)}/qa`;
}

/** One question, deep-linked from its new-answer notice. */
export function businessQuestionPath(businessSlug: string, questionId: string): string {
  return `${businessQaPath(businessSlug)}/${encodeURIComponent(questionId)}`;
}

/** The `deep_link_tpl` form, for the test that holds the seeded copy to this path. */
export const QA_DEEP_LINK_TEMPLATES = {
  question: '/biz/{{businessSlug}}/qa/{{questionId}}',
} as const;

/*
 * ---------------------------------------------------------------------------
 * Ceilings and vocabularies
 * ---------------------------------------------------------------------------
 */

/**
 * The bounds no payload may exceed whatever an operator writes, as
 * `COMMUNITY_BODY_CEILING` is for a comment and `REVIEW_TEXT_CEILING` for a
 * review. The operator's own limits are `qa.limits.questionMax` and
 * `qa.limits.answerMax`, which these cap.
 *
 * A question is bounded far below an answer on purpose: "do you have parking?"
 * is the shape of the thing, and a question long enough to need scrolling is
 * a review filed in the wrong place.
 */
export const QA_QUESTION_CEILING = 1_000;
export const QA_ANSWER_CEILING = COMMUNITY_BODY_CEILING;

/**
 * How a question's answers are ordered.
 *
 * `helpful` is the default and is what the helpful vote is *for* — several
 * answers to one question is §20's first row, and the votes are how a reader
 * finds the one that settled it. `newest` exists because a business that has
 * just corrected an out-of-date answer needs its correction findable.
 */
export const QA_SORTS = ['helpful', 'newest'] as const;
export const QaSortSchema = z.enum(QA_SORTS);
export type QaSort = z.infer<typeof QaSortSchema>;

/*
 * ---------------------------------------------------------------------------
 * Who wrote it — §20's "owner indicator" and "role labeling"
 * ---------------------------------------------------------------------------
 */

/**
 * An author, plus what they are to the business being asked about.
 *
 * `roleLabel` is the **label of a role they hold at this business right now**
 * ("Owner", "Manager", "Customer Service" — `roleDefinition(key).label` from
 * the RBAC catalogue), and `null` for a member of the public. `isOwner` is
 * §20's owner indicator, separated out because "an answer from the business"
 * is the distinction a reader actually needs and every other role is detail.
 *
 * Both are **derived when the answer is read**, not stamped on the row when it
 * was written. A label frozen at write time keeps calling somebody "Owner"
 * after they have sold the business, which is the one direction in which a
 * wrong label misleads a reader about who is talking. The cost is one
 * `assignmentsAt(businessId)` per page. PRD §12 q560.
 */
export const QaAuthorSchema = CommunityAuthorSchema.extend({
  roleLabel: z.string().min(1).max(120).nullable(),
  isOwner: z.boolean(),
}).strict();
export type QaAuthor = z.infer<typeof QaAuthorSchema>;

/*
 * ---------------------------------------------------------------------------
 * Questions and answers
 * ---------------------------------------------------------------------------
 */

export const QaQuestionWriteSchema = z
  .object({ body: z.string().trim().min(1).max(QA_QUESTION_CEILING) })
  .strict();
export type QaQuestionWrite = z.infer<typeof QaQuestionWriteSchema>;

export const QaAnswerWriteSchema = z
  .object({ body: z.string().trim().min(1).max(QA_ANSWER_CEILING) })
  .strict();
export type QaAnswerWrite = z.infer<typeof QaAnswerWriteSchema>;

/**
 * One answer. `body` is `null` on a tombstone and only on a tombstone; the
 * four `can*` booleans are what this viewer may do, so a client renders
 * buttons it can press rather than buttons that 403.
 */
export const QaAnswerSchema = z
  .object({
    id: IdSchema,
    questionId: IdSchema,
    author: QaAuthorSchema.nullable(),
    body: z.string().nullable(),
    status: CommunityPostStatusSchema,
    helpfulCount: z.int().min(0),
    votedHelpful: z.boolean(),
    canEdit: z.boolean(),
    canDelete: z.boolean(),
    canModerate: z.boolean(),
    /** False on your own answer, and for a signed-out reader (q558). */
    canVote: z.boolean(),
    editedAt: IsoDateTimeSchema.nullable(),
    createdAt: IsoDateTimeSchema,
  })
  .strict();
export type QaAnswer = z.infer<typeof QaAnswerSchema>;

export const QaQuestionSchema = z
  .object({
    id: IdSchema,
    businessId: IdSchema,
    author: QaAuthorSchema.nullable(),
    body: z.string().nullable(),
    status: CommunityPostStatusSchema,
    answerCount: z.int().min(0),
    followedByViewer: z.boolean(),
    canEdit: z.boolean(),
    canDelete: z.boolean(),
    canModerate: z.boolean(),
    canAnswer: z.boolean(),
    editedAt: IsoDateTimeSchema.nullable(),
    createdAt: IsoDateTimeSchema,
    /**
     * The first page of answers, in {@link compareQaAnswers} order. A list
     * route fills it so a business page renders questions **with** their
     * answers in one read; the detail route returns every answer.
     */
    answers: z.array(QaAnswerSchema),
  })
  .strict();
export type QaQuestion = z.infer<typeof QaQuestionSchema>;

/**
 * Offset paging, the arrangement `reviews` already uses in this module: a
 * question list is read by people who jump to page three, and the counts are
 * small enough that the keyset argument the feed and the follower walk make
 * does not apply.
 */
export const QaQuestionPageSchema = z
  .object({
    items: z.array(QaQuestionSchema),
    total: z.int().min(0),
    hasMore: z.boolean(),
  })
  .strict();
export type QaQuestionPage = z.infer<typeof QaQuestionPageSchema>;

/**
 * What a composer may not set, read from the owner (`GET …/qa/rules`).
 *
 * Three facts a surface cannot derive and must not restate. The lengths are
 * `qa.limits.questionMax` / `answerMax`, which are **region-scoped config rows
 * far below the ceilings** — 500 and 2 000 against {@link QA_QUESTION_CEILING}'s
 * 1 000 and {@link QA_ANSWER_CEILING}'s 20 000 — so a form whose `maxlength`
 * came from the ceiling would accept twice what the API takes and turn a typed
 * paragraph into a 400. P82b's rule: a rule the surface may not edit is read
 * from the owner rather than copied into the app.
 *
 * `canAsk` exists because the list carries no page-level signal and a listing
 * with **no questions yet** is exactly the one where somebody wants to ask.
 * It is `QaQuestion.canAnswer`'s semantics applied to the listing — the
 * category allows Q&A *and* there is a viewer — so a signed-out reader is told
 * to sign in (the surface knows that by itself) and a reader on a listing
 * whose category has no Q&A section is told that instead of pressing a button
 * that 403s. Reads never require the category, so this can be `false` on a
 * page that still lists questions people asked before it was turned off.
 */
export const QaRulesSchema = z
  .object({
    canAsk: z.boolean(),
    questionMax: z.int().min(1).max(QA_QUESTION_CEILING),
    answerMax: z.int().min(1).max(QA_ANSWER_CEILING),
  })
  .strict();
export type QaRules = z.infer<typeof QaRulesSchema>;

/**
 * Most helpful first, then most recent, then by id.
 *
 * The id is not decoration: two answers written in the same millisecond with
 * no votes would otherwise swap places between two reads of the same page,
 * which is the same total-order argument `buildSort` makes for search.
 */
export function compareQaAnswers(
  left: Pick<QaAnswer, 'id' | 'helpfulCount' | 'createdAt'>,
  right: Pick<QaAnswer, 'id' | 'helpfulCount' | 'createdAt'>,
): number {
  if (left.helpfulCount !== right.helpfulCount) return right.helpfulCount - left.helpfulCount;
  if (left.createdAt !== right.createdAt) return right.createdAt.localeCompare(left.createdAt);
  return left.id.localeCompare(right.id);
}

/*
 * ---------------------------------------------------------------------------
 * Which controls a surface draws — the web and the phone (TASK-094g)
 * ---------------------------------------------------------------------------
 */

/**
 * What a reader may do with one question, drawn by every surface.
 *
 * Moved here from `apps/web`'s question card when the phone became the second
 * surface (P56's test: a second copy could decide differently — a phone that
 * offered Report on your own question, or Follow on a tombstone, would be a
 * button the API refuses).
 *
 * - `answer` is the API's own `canAnswer` — the category allows Q&A *and* there
 *   is a viewer who is not barred.
 * - `follow` needs a session and a question that still has words: following a
 *   withdrawn question is following nothing.
 * - `report` needs a session, a body to complain about, and somebody else's
 *   question — `canEdit` is true exactly on your own.
 * - `hiddenAnswers` is how many answers a list read left off (the list carries
 *   `qa.limits.answersPerQuestion` of them); `full` is the question's own page,
 *   which carries every one.
 */
export interface QaQuestionControls {
  readonly answer: boolean;
  readonly follow: boolean;
  readonly report: boolean;
  readonly hiddenAnswers: number;
}

export function qaQuestionControls(
  question: Pick<QaQuestion, 'body' | 'canAnswer' | 'canEdit' | 'answerCount' | 'answers'>,
  viewer: { readonly signedIn: boolean; readonly full: boolean },
): QaQuestionControls {
  const hasBody = question.body !== null;
  return {
    answer: question.canAnswer,
    follow: viewer.signedIn && hasBody,
    report: viewer.signedIn && hasBody && !question.canEdit,
    hiddenAnswers: viewer.full ? 0 : Math.max(0, question.answerCount - question.answers.length),
  };
}

/**
 * What a reader may do with one answer. A tombstone offers nothing; the vote
 * is the API's `canVote` (false on your own answer and signed out, q558), and
 * Report is somebody else's answer to a signed-in reader.
 */
export interface QaAnswerControls {
  readonly vote: boolean;
  readonly report: boolean;
}

export function qaAnswerControls(
  answer: Pick<QaAnswer, 'body' | 'canVote' | 'canEdit'>,
  viewer: { readonly signedIn: boolean },
): QaAnswerControls {
  if (answer.body === null) return { vote: false, report: false };
  return { vote: answer.canVote, report: viewer.signedIn && !answer.canEdit };
}

/*
 * ---------------------------------------------------------------------------
 * "Enable by category" — feature map §20, Super Admin column
 * ---------------------------------------------------------------------------
 */

/**
 * May a business filed under this category path have a Q&A section?
 *
 * `path` is one category and every ancestor, **broadest first** — the shape
 * `CategoryService.ancestors` returns and `evaluateCategoryEligibility` takes.
 * The semantics are deliberately that function's, minus the per-category
 * `enabled` flag `qa.enabled_categories` has no room for:
 *
 * 1. **An empty list is no rule**, so Q&A is available everywhere until an
 *    operator decides otherwise. The `business_qa` flag is the off switch;
 *    this is the refinement, and a refinement that defaulted to refusing
 *    everything would make the flag meaningless.
 * 2. **A non-empty list is an allow-list**, matched anywhere on the path — so
 *    "Q&A is for restaurants" is one row naming *Restaurants* rather than one
 *    row per cuisine underneath it.
 * 3. **An empty path is refused** whenever the list is non-empty. A business
 *    whose category the server could not establish is precisely the one a
 *    restriction exists to stop, the posture `evaluateCategoryEligibility` and
 *    `ModeEligibilityRegistry` both take.
 *
 * A business filed under several categories resolves several paths and is
 * allowed if **any** of them is — {@link qaCategoryAllowsAny}. That OR is the
 * caller's, not this function's, so the semantics above stay one path wide and
 * testable.
 */
export function qaCategoryAllows(
  enabledCategoryIds: readonly string[],
  path: readonly { readonly id: string }[],
): boolean {
  if (enabledCategoryIds.length === 0) return true;
  if (path.length === 0) return false;
  const enabled = new Set(enabledCategoryIds);
  return path.some((node) => enabled.has(node.id));
}

/** {@link qaCategoryAllows} over every path a business's categories resolve to. */
export function qaCategoryAllowsAny(
  enabledCategoryIds: readonly string[],
  paths: readonly (readonly { readonly id: string }[])[],
): boolean {
  if (enabledCategoryIds.length === 0) return true;
  return paths.some((path) => qaCategoryAllows(enabledCategoryIds, path));
}

/** `qa.limits` — §20's "limits", every value a working default (q559). */
export const QaLimitsSchema = z
  .object({
    questionsPerDay: z.int().min(0).max(1_000),
    answersPerDay: z.int().min(0).max(1_000),
    questionMax: z.int().min(1).max(QA_QUESTION_CEILING),
    answerMax: z.int().min(1).max(QA_ANSWER_CEILING),
    /** Answers carried on each question of a list page. */
    answersPerQuestion: z.int().min(0).max(50),
  })
  .strict();
export type QaLimits = z.infer<typeof QaLimitsSchema>;

/** `qa.rag_grounding` — how much context the RAG answer is given (q561). */
export const QaRagGroundingSchema = z
  .object({
    reviews: z.int().min(0).max(50),
    answers: z.int().min(0).max(50),
    /** Longest excerpt taken from any one source, in characters. */
    excerpt: z.int().min(80).max(2_000),
  })
  .strict();
export type QaRagGrounding = z.infer<typeof QaRagGroundingSchema>;

/*
 * ---------------------------------------------------------------------------
 * The AI RAG answer — feature map §20 row 2
 * ---------------------------------------------------------------------------
 */

/**
 * What a citation points at.
 *
 * `listing` is the business's own copy (description, specialties, history,
 * attributes, hours) and carries no id, because "the listing said so" is one
 * source however many fields it was assembled from. The other two are rows a
 * reader can open.
 */
export const QA_CITATION_KINDS = ['listing', 'review', 'answer'] as const;
export const QaCitationKindSchema = z.enum(QA_CITATION_KINDS);
export type QaCitationKind = z.infer<typeof QaCitationKindSchema>;

export const QaCitationSchema = z
  .object({
    kind: QaCitationKindSchema,
    /** `null` for `listing`; the review or answer id otherwise. */
    id: IdSchema.nullable(),
    /** The text the model was shown, so a reader can check the answer against it. */
    excerpt: z.string().min(1),
  })
  .strict();
export type QaCitation = z.infer<typeof QaCitationSchema>;

/**
 * One piece of grounding, with the short tag the model is asked to cite it by.
 *
 * Tags rather than ids because an id in a prompt is a 36-character string the
 * model has to reproduce exactly to be understood, and a model that mistypes
 * one character produces an uncitable answer. `R1`/`A2`/`L1` it can copy.
 */
export interface QaGroundingSource {
  readonly tag: string;
  readonly citation: QaCitation;
}

export const QaRagAnswerSchema = z
  .object({
    answer: z.string().min(1),
    /** Never empty: an answer citing nothing is not returned at all. */
    citations: z.array(QaCitationSchema).min(1),
  })
  .strict();
export type QaRagAnswer = z.infer<typeof QaRagAnswerSchema>;

/**
 * What `POST /businesses/:businessId/qa/ai` answers.
 *
 * `available: false` is every way the model can fail to produce a grounded
 * answer — switched off, no registered prompt, refused, too slow, prose
 * instead of JSON, or an answer that cited nothing — collapsed into one, the
 * way `ServiceSuggestion.aiAvailable` and the waitlist estimate's `source`
 * already are. A client renders the section or does not; it never renders an
 * error, because there is nothing the reader could do about any of them.
 */
export const QaAiAnswerSchema = z
  .object({
    available: z.boolean(),
    answer: z.string().nullable(),
    citations: z.array(QaCitationSchema),
  })
  .strict();
export type QaAiAnswer = z.infer<typeof QaAiAnswerSchema>;

/** What the model is asked to return. Non-strict: a model adds fields. */
const RagOutputSchema = z.object({
  answer: z.string(),
  citations: z.array(z.string()),
});

/**
 * Turn a completion into a grounded answer, or into `null`.
 *
 * `null` for: text that is not JSON, JSON of the wrong shape, an empty answer,
 * and — the one that matters — an answer whose citations name nothing that was
 * actually supplied. That last case is why this returns a type at all rather
 * than a string: a model asked to cite its sources will sometimes cite a
 * plausible-looking tag it invented, and an answer grounded in an invented
 * source is worse than no answer, because it reads exactly like a real one.
 *
 * Unknown tags are dropped rather than failing the whole answer — a model that
 * cites `R1` and `R9` when only `R1` exists did find a real source — but an
 * answer left with no citation at all is refused.
 */
export function parseRagAnswer(
  text: string,
  sources: readonly QaGroundingSource[],
): QaRagAnswer | null {
  let json: unknown;
  try {
    const start = text.indexOf('{');
    const end = text.lastIndexOf('}');
    if (start < 0 || end < start) return null;
    json = JSON.parse(text.slice(start, end + 1));
  } catch {
    return null;
  }

  const parsed = RagOutputSchema.safeParse(json);
  if (!parsed.success) return null;

  const answer = parsed.data.answer.trim();
  if (answer.length === 0) return null;

  const byTag = new Map(sources.map((source) => [source.tag.toUpperCase(), source.citation]));
  const seen = new Set<string>();
  const citations: QaCitation[] = [];

  for (const raw of parsed.data.citations) {
    const tag = raw.trim().toUpperCase();
    const citation = byTag.get(tag);
    if (citation === undefined || seen.has(tag)) continue;
    seen.add(tag);
    citations.push(citation);
  }

  if (citations.length === 0) return null;
  return { answer, citations };
}
