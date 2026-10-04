/**
 * Dates powered by Bee — the AI dating assistant pilot (`DATE-7`; feature map
 * §15 "Dates powered by Bee (AI assistant, questionnaire, no-swipe matching,
 * invite-only pilot)"; TASK-105b, ADR-161).
 *
 * **What Bee is, in this build.** A person in the pilot answers a short
 * questionnaire an administrator curates. Once a day Bee proposes a few people
 * to them — no deck, no swiping — drawn from the same eligible pool the People
 * deck uses and chosen by a model over **the questionnaire answers alone**.
 * Both people see the proposal; when both accept it, it is a match (P67's,
 * `origin: 'bee'`). Nobody outside the pilot is ever proposed or shown one.
 *
 * **Who is in the pilot is not decided here.** It is `bee_pilot`'s `beta`
 * cohort and `countries` (ADR-015) and, inside them, the `bee` arm of the
 * `bee_pilot` experiment surface (ADR-160). The API asks those two things and
 * nothing else; this file only states the rules that are Bee's own.
 *
 * **The questionnaire is choices, never free text** (PRD §12 q1082). What Bee
 * sends a model about a person is the labels of the options they picked —
 * catalogue text an administrator wrote — so no sentence a member typed ever
 * reaches a vendor, and the scrubber has nothing it could miss.
 */

import { z } from 'zod';
import { cmsLocalizedSchema } from './cms.js';
import { FlagStateSchema } from './flags.js';
import { CountryCodeSchema, IdSchema, IsoDateTimeSchema } from './primitives.js';

/*
 * ---------------------------------------------------------------------------
 * The questionnaire catalogue (admin CMS)
 * ---------------------------------------------------------------------------
 */

/** `single` — pick one; `multi` — pick any; `scale` — a whole number on `BEE_SCALE`. */
export const BEE_QUESTION_KINDS = ['single', 'multi', 'scale'] as const;
export const BeeQuestionKindSchema = z.enum(BEE_QUESTION_KINDS);
export type BeeQuestionKind = z.infer<typeof BeeQuestionKindSchema>;

/** The one scale every `scale` question uses, so two answers are always comparable. */
export const BEE_SCALE = Object.freeze({ min: 1, max: 5 });

/**
 * `draft` → `live` → `retired`.
 *
 * Only a `live` question is asked and only a `live` answer is ever shown to a
 * model. A draft is the editor's alone and may be deleted; a retired question
 * is read-only and its answers stay with the people who gave them (they are
 * exported and erased like the rest) but stop counting.
 */
export const BEE_QUESTION_STATES = ['draft', 'live', 'retired'] as const;
export const BeeQuestionStateSchema = z.enum(BEE_QUESTION_STATES);
export type BeeQuestionState = z.infer<typeof BeeQuestionStateSchema>;

export const BEE_QUESTION_ACTIONS = ['publish', 'retire'] as const;
export const BeeQuestionActionSchema = z.enum(BEE_QUESTION_ACTIONS);
export type BeeQuestionAction = z.infer<typeof BeeQuestionActionSchema>;

const QUESTION_TRANSITIONS: Readonly<
  Record<BeeQuestionAction, { from: BeeQuestionState; to: BeeQuestionState }>
> = {
  publish: { from: 'draft', to: 'live' },
  retire: { from: 'live', to: 'retired' },
};

/** The state an action leads to, or `undefined` when it is not allowed from `state`. */
export function beeQuestionTransition(
  state: BeeQuestionState,
  action: BeeQuestionAction,
): BeeQuestionState | undefined {
  const transition = QUESTION_TRANSITIONS[action];
  return transition.from === state ? transition.to : undefined;
}

/** A question's or an option's own key: lower-case words joined by `_`. */
export const BeeQuestionKeySchema = z.string().regex(/^[a-z][a-z0-9_]{1,62}$/u, {
  message: 'Lower-case letters, digits and underscores, starting with a letter.',
});
export const BeeOptionKeySchema = z.string().regex(/^[a-z][a-z0-9_]{0,39}$/u, {
  message: 'Lower-case letters, digits and underscores, starting with a letter.',
});

/** Most options a choice question may offer, and most questions one questionnaire may hold. */
export const BEE_MAX_OPTIONS = 12;
export const BEE_MAX_QUESTIONS = 50;
export const BEE_MAX_POSITION = 500;

const Label = (max: number) => z.string().trim().min(1).max(max);

export const BeeOptionSchema = z
  .object({
    key: BeeOptionKeySchema,
    labels: cmsLocalizedSchema(Label(120)),
  })
  .strict();
export type BeeOption = z.infer<typeof BeeOptionSchema>;

const BeeQuestionFieldsShape = {
  kind: BeeQuestionKindSchema,
  prompt: cmsLocalizedSchema(Label(300)),
  /** Two to `BEE_MAX_OPTIONS` for a choice question; none for a scale. */
  options: z.array(BeeOptionSchema).max(BEE_MAX_OPTIONS),
  /** Whether the questionnaire counts as complete without it. */
  required: z.boolean(),
  /** Ascending; ties broken by key. */
  position: z.int().min(0).max(BEE_MAX_POSITION),
};

interface QuestionIssue {
  readonly path: (string | number)[];
  readonly message: string;
}

function optionIssues(value: {
  kind: BeeQuestionKind;
  options: readonly BeeOption[];
}): QuestionIssue[] {
  if (value.kind === 'scale') {
    return value.options.length === 0
      ? []
      : [
          {
            path: ['options'],
            message: `A scale question has no options (it is ${BEE_SCALE.min}–${BEE_SCALE.max}).`,
          },
        ];
  }
  const issues: QuestionIssue[] = [];
  if (value.options.length < 2) {
    issues.push({ path: ['options'], message: 'A choice question offers at least two options.' });
  }
  if (new Set(value.options.map((option) => option.key)).size !== value.options.length) {
    issues.push({ path: ['options'], message: 'Each option has its own key.' });
  }
  return issues;
}

const withOptionIssues = <T extends { kind: BeeQuestionKind; options: readonly BeeOption[] }>(
  value: T,
  context: z.RefinementCtx,
): void => {
  for (const issue of optionIssues(value)) {
    context.addIssue({ code: 'custom', path: issue.path, message: issue.message });
  }
};

/** `PUT /admin/dating/bee/questions/:key` — replace the editable fields. */
export const BeeQuestionUpdateSchema = z
  .object(BeeQuestionFieldsShape)
  .strict()
  .superRefine(withOptionIssues);
export type BeeQuestionUpdate = z.infer<typeof BeeQuestionUpdateSchema>;

/** `POST /admin/dating/bee/questions` — a new draft. */
export const BeeQuestionInputSchema = z
  .object({ key: BeeQuestionKeySchema, ...BeeQuestionFieldsShape })
  .strict()
  .superRefine(withOptionIssues);
export type BeeQuestionInput = z.infer<typeof BeeQuestionInputSchema>;

/**
 * What is wrong with an edit for the question's state; empty when nothing.
 *
 * A draft may change anything. A **live** question has been answered, and an
 * answer is a list of option keys, so its kind is frozen and **no option may
 * be removed** — an answer naming a key that no longer exists would be shown
 * to nobody and counted by nothing. Labels, `required`, the order and new
 * options stay editable. A retired question is read-only.
 */
export function beeQuestionUpdateIssues(
  state: BeeQuestionState,
  before: { readonly kind: BeeQuestionKind; readonly options: readonly { key: string }[] },
  update: BeeQuestionUpdate,
): string[] {
  if (state === 'retired') return ['A retired question is read-only.'];
  if (state === 'draft') return [];
  const issues: string[] = [];
  if (update.kind !== before.kind) {
    issues.push('A live question keeps its kind — retire it and write a new one.');
  }
  const kept = new Set(update.options.map((option) => option.key));
  const removed = before.options.filter((option) => !kept.has(option.key)).map((o) => o.key);
  if (removed.length > 0) {
    issues.push(
      `A live question keeps every option people may have picked (${removed.join(', ')}).`,
    );
  }
  return issues;
}

/** One question as `/admin/dating/bee/questions` reads it. */
export const BeeQuestionSchema = z
  .object({
    key: BeeQuestionKeySchema,
    ...BeeQuestionFieldsShape,
    state: BeeQuestionStateSchema,
    publishedAt: IsoDateTimeSchema.nullable(),
    retiredAt: IsoDateTimeSchema.nullable(),
    createdAt: IsoDateTimeSchema,
    updatedAt: IsoDateTimeSchema,
  })
  .strict();
export type BeeQuestion = z.infer<typeof BeeQuestionSchema>;

export const BeeQuestionListSchema = z.object({ items: z.array(BeeQuestionSchema) }).strict();
export type BeeQuestionList = z.infer<typeof BeeQuestionListSchema>;

/** `POST /admin/dating/bee/questions/:key/status`. */
export const BeeQuestionTransitionInputSchema = z
  .object({ action: BeeQuestionActionSchema })
  .strict();
export type BeeQuestionTransitionInput = z.infer<typeof BeeQuestionTransitionInputSchema>;

/*
 * ---------------------------------------------------------------------------
 * A member's answers
 * ---------------------------------------------------------------------------
 */

/** Option keys for a choice question; a whole number on `BEE_SCALE` for a scale. */
export const BeeAnswerValueSchema = z.union([
  z.array(BeeOptionKeySchema).min(1).max(BEE_MAX_OPTIONS),
  z.int().min(BEE_SCALE.min).max(BEE_SCALE.max),
]);
export type BeeAnswerValue = z.infer<typeof BeeAnswerValueSchema>;

export const BeeAnswerSchema = z
  .object({ questionKey: BeeQuestionKeySchema, value: BeeAnswerValueSchema })
  .strict();
export type BeeAnswer = z.infer<typeof BeeAnswerSchema>;

/**
 * `PUT /me/dating/bee/answers` — the answers to the questions listed; any
 * question not listed keeps the answer it had.
 */
export const BeeAnswersInputSchema = z
  .object({ answers: z.array(BeeAnswerSchema).min(1).max(BEE_MAX_QUESTIONS) })
  .strict()
  .refine(
    (input) =>
      new Set(input.answers.map((answer) => answer.questionKey)).size === input.answers.length,
    { message: 'Answer each question once.', path: ['answers'] },
  );
export type BeeAnswersInput = z.infer<typeof BeeAnswersInputSchema>;

/** The part of a question an answer is checked against. */
export interface BeeQuestionShape {
  readonly key: string;
  readonly kind: BeeQuestionKind;
  readonly options: readonly { readonly key: string }[];
  readonly required: boolean;
}

/** Why `value` is not an answer to `question`, or `null` when it is one. */
export function beeAnswerIssue(question: BeeQuestionShape, value: BeeAnswerValue): string | null {
  if (question.kind === 'scale') {
    return typeof value === 'number'
      ? null
      : `“${question.key}” is answered with a number from ${BEE_SCALE.min} to ${BEE_SCALE.max}.`;
  }
  if (typeof value === 'number') return `“${question.key}” is answered with its options.`;
  if (question.kind === 'single' && value.length !== 1) {
    return `“${question.key}” takes exactly one option.`;
  }
  if (new Set(value).size !== value.length) return `“${question.key}” lists an option twice.`;
  const known = new Set(question.options.map((option) => option.key));
  const unknown = value.filter((key) => !known.has(key));
  return unknown.length === 0 ? null : `“${question.key}” has no option ${unknown.join(', ')}.`;
}

/**
 * Whether a questionnaire is complete: there is at least one live question,
 * and every required one has an answer. With no live question Bee knows
 * nothing about anybody, which is not "complete".
 */
export function beeQuestionnaireComplete(
  liveQuestions: readonly BeeQuestionShape[],
  answeredKeys: ReadonlySet<string>,
): boolean {
  return (
    liveQuestions.length > 0 &&
    liveQuestions.every((question) => !question.required || answeredKeys.has(question.key))
  );
}

/*
 * ---------------------------------------------------------------------------
 * Compatibility — the ranking when no model answers
 * ---------------------------------------------------------------------------
 */

/**
 * How alike two answers to one question are, 0…1: the same option (single),
 * the shared share of every option either picked (multi, Jaccard), or the
 * distance across the scale (scale). Two answers of the wrong shape score 0.
 */
export function beeAnswerSimilarity(
  question: Pick<BeeQuestionShape, 'kind'>,
  a: BeeAnswerValue,
  b: BeeAnswerValue,
): number {
  if (question.kind === 'scale') {
    if (typeof a !== 'number' || typeof b !== 'number') return 0;
    return 1 - Math.abs(a - b) / (BEE_SCALE.max - BEE_SCALE.min);
  }
  if (typeof a === 'number' || typeof b === 'number') return 0;
  const left = new Set(a);
  const right = new Set(b);
  const shared = [...left].filter((key) => right.has(key)).length;
  const union = new Set([...left, ...right]).size;
  return union === 0 ? 0 : shared / union;
}

/**
 * The mean similarity over the live questions **both** people answered, or
 * `null` when they share none — a pair Bee has nothing to say about is not a
 * pair that scored zero. `shared` is how many questions the mean is over.
 */
export function beeCompatibility(
  liveQuestions: readonly Pick<BeeQuestionShape, 'key' | 'kind'>[],
  a: ReadonlyMap<string, BeeAnswerValue>,
  b: ReadonlyMap<string, BeeAnswerValue>,
): { readonly score: number | null; readonly shared: number } {
  let total = 0;
  let shared = 0;
  for (const question of liveQuestions) {
    const left = a.get(question.key);
    const right = b.get(question.key);
    if (left === undefined || right === undefined) continue;
    total += beeAnswerSimilarity(question, left, right);
    shared += 1;
  }
  return { score: shared === 0 ? null : total / shared, shared };
}

/*
 * ---------------------------------------------------------------------------
 * The model's answer
 * ---------------------------------------------------------------------------
 */

/** Longest reason Bee may give for a proposal; a longer one is dropped, the pick kept. */
export const BEE_REASON_MAX_LENGTH = 280;

/**
 * What the `bee.proposal_prompt_key` prompt must answer: the candidates it
 * picks, by the tag it was given (`C1`…`Cn`, never an id), best first, each
 * with one sentence addressed to **both** people. Strict: prose, an id or an
 * extra field is not an answer, and Bee falls back to the answers' ranking.
 */
export const BeeModelAnswerSchema = z
  .object({
    picks: z
      .array(
        z
          .object({
            tag: z.string().regex(/^C[1-9][0-9]{0,2}$/u),
            reason: z.string(),
          })
          .strict(),
      )
      .max(100),
  })
  .strict();
export type BeeModelAnswer = z.infer<typeof BeeModelAnswerSchema>;

/**
 * The model's picks resolved against the tags it was given: an unknown tag or
 * a repeat is dropped (an invented candidate reads exactly like a real one),
 * a reason that is blank or too long becomes `null`, and the list is cut to
 * `limit`.
 */
export function beeResolvePicks<T>(
  answer: BeeModelAnswer,
  byTag: ReadonlyMap<string, T>,
  limit: number,
): { readonly candidate: T; readonly reason: string | null }[] {
  const seen = new Set<string>();
  const picks: { candidate: T; reason: string | null }[] = [];
  for (const pick of answer.picks) {
    const candidate = byTag.get(pick.tag);
    if (candidate === undefined || seen.has(pick.tag)) continue;
    seen.add(pick.tag);
    const reason = pick.reason.trim();
    picks.push({
      candidate,
      reason: reason.length === 0 || reason.length > BEE_REASON_MAX_LENGTH ? null : reason,
    });
    if (picks.length >= limit) break;
  }
  return picks;
}

/*
 * ---------------------------------------------------------------------------
 * Proposals
 * ---------------------------------------------------------------------------
 */

/**
 * Stored: `open`, `matched`, `declined`. `expired` is derived — an open
 * proposal past `expiresAt` — so no job has to run for one to stop counting.
 */
export const BEE_PROPOSAL_STATUSES = ['open', 'matched', 'declined', 'expired'] as const;
export const BeeProposalStatusSchema = z.enum(BEE_PROPOSAL_STATUSES);
export type BeeProposalStatus = z.infer<typeof BeeProposalStatusSchema>;

export const BEE_STORED_PROPOSAL_STATUSES = [
  'open',
  'matched',
  'declined',
] as const satisfies readonly BeeProposalStatus[];
export type BeeStoredProposalStatus = (typeof BEE_STORED_PROPOSAL_STATUSES)[number];

/** Each person's answer to a proposal. */
export const BEE_DECISIONS = ['pending', 'accepted', 'declined'] as const;
export const BeeDecisionSchema = z.enum(BEE_DECISIONS);
export type BeeDecision = z.infer<typeof BeeDecisionSchema>;

/** Who chose the pair: the model, or the answers' ranking because no model answered. */
export const BEE_RANKERS = ['model', 'answers'] as const;
export const BeeRankerSchema = z.enum(BEE_RANKERS);
export type BeeRanker = z.infer<typeof BeeRankerSchema>;

/** The status a stored proposal has at `now`. */
export function beeProposalStatusAt(
  stored: { readonly status: BeeStoredProposalStatus; readonly expiresAt: Date },
  now: Date,
): BeeProposalStatus {
  return stored.status === 'open' && now.getTime() >= stored.expiresAt.getTime()
    ? 'expired'
    : stored.status;
}

export const BEE_RESPONSES = ['accept', 'decline'] as const;
export const BeeResponseSchema = z.enum(BEE_RESPONSES);
export type BeeResponse = z.infer<typeof BeeResponseSchema>;

/** Why an answer to a proposal is refused. */
export type BeeRespondRefusal = 'expired' | 'closed' | 'already_answered';

/**
 * What one person's answer does to a proposal — the table the service applies
 * under the row lock:
 *
 * - an expired or closed proposal refuses (`expired`, `closed`);
 * - the same answer again changes nothing (`unchanged`) — a retried accept of
 *   the proposal that became a match answers that match;
 * - a different answer after one was given refuses (`already_answered`);
 * - a decline closes it for both (`declined`);
 * - an accept is `match` when the other person has accepted, else `accepted`.
 */
export function beeRespondDecision(
  proposal: {
    readonly status: BeeStoredProposalStatus;
    readonly expiresAt: Date;
    readonly mine: BeeDecision;
    readonly theirs: BeeDecision;
  },
  response: BeeResponse,
  now: Date,
): 'accepted' | 'match' | 'declined' | 'unchanged' | BeeRespondRefusal {
  const wanted: BeeDecision = response === 'accept' ? 'accepted' : 'declined';
  if (proposal.mine === wanted && proposal.status !== 'open') {
    return proposal.status === (wanted === 'accepted' ? 'matched' : 'declined')
      ? 'unchanged'
      : 'closed';
  }
  const status = beeProposalStatusAt(proposal, now);
  if (status === 'expired') return 'expired';
  if (status !== 'open') return 'closed';
  if (proposal.mine === wanted) return 'unchanged';
  if (proposal.mine !== 'pending') return 'already_answered';
  if (response === 'decline') return 'declined';
  return proposal.theirs === 'accepted' ? 'match' : 'accepted';
}

/*
 * ---------------------------------------------------------------------------
 * What a member reads
 * ---------------------------------------------------------------------------
 */

/** A live question as a member is asked it: every language, the client picks. */
export const BeeQuestionViewSchema = z
  .object({
    key: BeeQuestionKeySchema,
    kind: BeeQuestionKindSchema,
    prompt: z.record(z.string(), z.string()),
    options: z.array(
      z.object({ key: BeeOptionKeySchema, labels: z.record(z.string(), z.string()) }).strict(),
    ),
    required: z.boolean(),
    /** `BEE_SCALE` for a scale question, `null` for a choice. */
    scale: z.object({ min: z.int(), max: z.int() }).strict().nullable(),
  })
  .strict();
export type BeeQuestionView = z.infer<typeof BeeQuestionViewSchema>;

/**
 * `GET /me/dating/bee`. Outside the pilot — not invited, the wrong country,
 * the flag off, the swipe arm or no running experiment — it is `offered:
 * false` and nothing else: the questions are not shown to somebody Bee will
 * never propose anybody to.
 */
export const BeeHomeSchema = z.discriminatedUnion('offered', [
  z.object({ offered: z.literal(false) }).strict(),
  z
    .object({
      offered: z.literal(true),
      questions: z.array(BeeQuestionViewSchema),
      answers: z.array(BeeAnswerSchema),
      complete: z.boolean(),
    })
    .strict(),
]);
export type BeeHome = z.infer<typeof BeeHomeSchema>;

/**
 * One proposal as one of its two people reads it. `counterpartId` is the
 * other person (the client draws their card the way Discover's are drawn);
 * the other person's answer is **not** shown — only the match says both
 * said yes, which is the deck's own rule for likes.
 */
export const BeeProposalSchema = z
  .object({
    id: IdSchema,
    counterpartId: IdSchema,
    reason: z.string().nullable(),
    rankedBy: BeeRankerSchema,
    status: BeeProposalStatusSchema,
    myDecision: BeeDecisionSchema,
    matchId: IdSchema.nullable(),
    expiresAt: IsoDateTimeSchema,
    createdAt: IsoDateTimeSchema,
  })
  .strict();
export type BeeProposal = z.infer<typeof BeeProposalSchema>;

/**
 * `GET /me/dating/bee/proposals` — today's and every still-open proposal.
 * `reason` says why there are none to draw: the questionnaire is not
 * complete, or there is no location to draw candidates around.
 */
export const BeeProposalPageSchema = z
  .object({
    /** The UTC day the latest set was drawn for. */
    day: z.iso.date(),
    items: z.array(BeeProposalSchema),
    reason: z.enum(['questionnaire_incomplete', 'no_location']).nullable(),
  })
  .strict();
export type BeeProposalPage = z.infer<typeof BeeProposalPageSchema>;

export const BeeRespondInputSchema = z.object({ response: BeeResponseSchema }).strict();
export type BeeRespondInput = z.infer<typeof BeeRespondInputSchema>;

/**
 * `POST /me/dating/bee/proposals/:id` — the proposal as the answerer now reads
 * it, and whether this answer made the match (TASK-105c: a client parses it).
 */
export const BeeRespondResultSchema = z
  .object({ proposal: BeeProposalSchema, matched: z.boolean() })
  .strict();
export type BeeRespondResult = z.infer<typeof BeeRespondResultSchema>;

/*
 * ---------------------------------------------------------------------------
 * Super Admin — Dating ▸ Bee/Experiments
 * ---------------------------------------------------------------------------
 */

/** Most people one cohort may list — the flags' own bound on a targeting list. */
export const BEE_COHORT_MAX = 500;

/**
 * `GET /admin/dating/bee` — the assistant console, read-only: who the pilot
 * admits (the flag), what Bee runs (the prompt and the rules) and what it has
 * done (counts, never people). Each part names where it is edited.
 */
export const AdminBeeOverviewSchema = z
  .object({
    flag: z
      .object({
        key: z.literal('bee_pilot'),
        state: FlagStateSchema,
        cohortSize: z.int().nonnegative(),
        countries: z.array(z.string()),
        editedAt: z.string(),
      })
      .strict(),
    experiment: z
      .object({ surface: z.literal('bee_pilot'), arm: z.literal('bee'), editedAt: z.string() })
      .strict(),
    ai: z
      .object({
        enabled: z.boolean(),
        chatAvailable: z.boolean(),
        promptKey: z.string(),
        editedAt: z.string(),
      })
      .strict(),
    rules: z
      .object({
        dailyProposals: z.int().nonnegative(),
        shortlistSize: z.int().nonnegative(),
        proposalExpiryHours: z.int().nonnegative(),
        aiTimeoutMs: z.int().nonnegative(),
        editedAt: z.string(),
      })
      .strict(),
    questions: z.object({ draft: z.int(), live: z.int(), retired: z.int() }).strict(),
    answered: z.int().nonnegative(),
    proposals: z
      .object({
        open: z.int(),
        matched: z.int(),
        declined: z.int(),
        expired: z.int(),
        byModel: z.int(),
        byAnswers: z.int(),
      })
      .strict(),
  })
  .strict();
export type AdminBeeOverview = z.infer<typeof AdminBeeOverviewSchema>;

/** `GET /admin/dating/bee/cohort` — the invite list and the countries, as the flag holds them. */
export const AdminBeeCohortSchema = z
  .object({
    state: FlagStateSchema,
    countries: z.array(z.string()),
    members: z.array(z.object({ userId: IdSchema, displayName: z.string().nullable() }).strict()),
    max: z.int().positive(),
  })
  .strict();
export type AdminBeeCohort = z.infer<typeof AdminBeeCohortSchema>;

/** `POST /admin/dating/bee/cohort/members` — invite people. */
export const AdminBeeInviteInputSchema = z
  .object({ userIds: z.array(IdSchema).min(1).max(100) })
  .strict();
export type AdminBeeInviteInput = z.infer<typeof AdminBeeInviteInputSchema>;

/**
 * `PUT /admin/dating/bee/cohort/countries` — the countries the pilot runs in.
 * An empty list removes the restriction (the flags' own rule: an absent
 * dimension matches everybody), which the console must say out loud.
 */
export const AdminBeeCountriesInputSchema = z
  .object({ countries: z.array(CountryCodeSchema).max(BEE_COHORT_MAX) })
  .strict()
  .refine((input) => new Set(input.countries).size === input.countries.length, {
    message: 'List each country once.',
    path: ['countries'],
  });
export type AdminBeeCountriesInput = z.infer<typeof AdminBeeCountriesInputSchema>;
