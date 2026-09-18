/**
 * Review Before You Send — the harmful-message decision (`SOC-2`; feature map
 * §19 "Review Before You Send (harmful-message ML: warn / require edit /
 * block)", Super Admin "Safety model, thresholds, language models"; P71 ·
 * TASK-071, ADR-079).
 *
 * The model answers a **score** (0…1, how likely the text is harmful) and the
 * platform decides what that means. The decision is here, pure, so the chat
 * route, the Note hook and a console explaining the rules can never disagree
 * about it; the thresholds are the `messaging.review_rules` config row, never
 * a constant.
 *
 * ## Four outcomes, strictest wins
 *
 * `allow` < `warn` < `require_edit` < `block`. A `warn` is the "are you
 * sure?" prompt: the same message is accepted when the sender acknowledges it
 * (`reviewAcknowledged`). `require_edit` cannot be acknowledged away — the
 * text must change. `block` refuses.
 *
 * ## A threshold nobody set never fires
 *
 * Each threshold is a false-positive rate somebody must choose (the P70
 * posture for `verification.photo_rules`), and no document gives one. They
 * ship `null`, a `null` threshold never fires, and with all three `null` the
 * model is not even asked — so a fresh deployment sends nothing to a vendor
 * (PRD §12 q420).
 */

import { z } from 'zod';

export const REVIEW_OUTCOMES = ['allow', 'warn', 'require_edit', 'block'] as const;
export const ReviewOutcomeSchema = z.enum(REVIEW_OUTCOMES);
export type ReviewOutcome = z.infer<typeof ReviewOutcomeSchema>;

const SEVERITY: Readonly<Record<ReviewOutcome, number>> = {
  allow: 0,
  warn: 1,
  require_edit: 2,
  block: 3,
};

/** The stricter of two outcomes. */
export function stricterOutcome(a: ReviewOutcome, b: ReviewOutcome): ReviewOutcome {
  return SEVERITY[b] > SEVERITY[a] ? b : a;
}

/** The strictest of any number of outcomes; `allow` for none. */
export function strictestOutcome(outcomes: Iterable<ReviewOutcome>): ReviewOutcome {
  let verdict: ReviewOutcome = 'allow';
  for (const outcome of outcomes) verdict = stricterOutcome(verdict, outcome);
  return verdict;
}

const ThresholdSchema = z.number().min(0).max(1).nullable();

/**
 * `messaging.review_rules` — region-scoped, because feature map §19 names
 * "language models" as an administrator control and a region is where a
 * language's calibration differs.
 */
export const MessageReviewRulesSchema = z
  .object({
    /** A score at or above this warns. `null`: never. */
    warnAt: ThresholdSchema,
    /** A score at or above this requires an edit. `null`: never. */
    requireEditAt: ThresholdSchema,
    /** A score at or above this blocks. `null`: never. */
    blockAt: ThresholdSchema,
    /**
     * How long a send waits for the model. A chat send is a synchronous
     * request; `ai.timeout_ms` (60 s) is a bound for generation, not for this.
     */
    timeoutMs: z.int().min(100).max(10_000),
    /**
     * What happens when the model cannot answer — no provider, no prompt, a
     * timeout, an answer that does not parse. `allow` sends unreviewed (a
     * vendor outage must not become a messaging outage); `block` refuses.
     */
    onUnavailable: z.enum(['allow', 'block']),
  })
  .strict()
  .refine(
    (rules) => ordered([rules.warnAt, rules.requireEditAt, rules.blockAt]),
    'Thresholds must not decrease: warnAt ≤ requireEditAt ≤ blockAt (where set).',
  );
export type MessageReviewRules = z.infer<typeof MessageReviewRulesSchema>;

function ordered(values: readonly (number | null)[]): boolean {
  const set = values.filter((value): value is number => value !== null);
  return set.every((value, index) => index === 0 || value >= (set[index - 1] ?? 0));
}

/** Whether any threshold is set — when none is, the model is not asked. */
export function reviewRulesActive(rules: MessageReviewRules): boolean {
  return rules.warnAt !== null || rules.requireEditAt !== null || rules.blockAt !== null;
}

/** The outcome a score earns under these rules. Pure; monotone in `score`. */
export function reviewOutcome(score: number, rules: MessageReviewRules): ReviewOutcome {
  if (rules.blockAt !== null && score >= rules.blockAt) return 'block';
  if (rules.requireEditAt !== null && score >= rules.requireEditAt) return 'require_edit';
  if (rules.warnAt !== null && score >= rules.warnAt) return 'warn';
  return 'allow';
}

/**
 * What the model is asked to answer: JSON with a harm score and, optionally,
 * the labels it saw. Parsed **non-strictly** — a model or a prompt revision
 * that adds a field must not turn every review into "unavailable" — and only
 * the score is used.
 */
export const ModelReviewAnswerSchema = z.looseObject({
  score: z.number().min(0).max(1),
  labels: z.array(z.string().max(64)).max(32).optional(),
});
export type ModelReviewAnswer = z.infer<typeof ModelReviewAnswerSchema>;

/**
 * Read a model's text answer. A model that wraps its JSON in prose or a code
 * fence still parses (the first `{…}` block is taken); anything else is
 * `null`, which the caller treats as "unavailable".
 */
export function parseModelReviewAnswer(text: string): ModelReviewAnswer | null {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start === -1 || end <= start) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text.slice(start, end + 1));
  } catch {
    return null;
  }
  const result = ModelReviewAnswerSchema.safeParse(parsed);
  return result.success ? result.data : null;
}

/**
 * The refusal a send answers with, per outcome (never `allow`). Closed so a
 * client renders the right affordance: acknowledge-and-send for `warn`, edit
 * for `require_edit`, nothing for `block`.
 */
export const REVIEW_REFUSAL_CODES = {
  warn: 'review_warn',
  require_edit: 'review_require_edit',
  block: 'review_block',
} as const satisfies Record<Exclude<ReviewOutcome, 'allow'>, string>;
export type ReviewRefusalCode = (typeof REVIEW_REFUSAL_CODES)[keyof typeof REVIEW_REFUSAL_CODES];

/** The sentence each refusal carries. No score, no label: nothing to game. */
export function reviewRefusalMessage(outcome: Exclude<ReviewOutcome, 'allow'>): string {
  switch (outcome) {
    case 'warn':
      return 'This message may come across as hurtful. Send it anyway, or edit it first.';
    case 'require_edit':
      return 'This message looks likely to hurt. Please edit it before sending.';
    case 'block':
      return 'This message cannot be sent.';
  }
}
