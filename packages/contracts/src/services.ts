/**
 * Request a Quote, leads, quotes, response metrics and appointments — `SVC-1`
 * (feature map §21; P80, ADR-088).
 *
 * Feature map §21 is five rows and every one of them is a rule somebody else
 * also has to apply: the consumer's form validates the answers the API
 * validates, the dashboard draws the lead statuses the API moves, the
 * comparison a consumer reads is the one the API ranked, and a business's
 * response rate on its page is the figure its dashboard explains. So the
 * rules are here, as pure functions, and `modules/services` locks, reads,
 * asks one of these, writes and announces.
 *
 * What is deliberately **not** decided here:
 *
 * - **Who may receive a lead.** That is `can('raq')` asked on the business
 *   owner's plan — the flag, the category's eligibility (`TAX-4`) and the plan
 *   in one question — plus the business's own "accepting requests" switch. This
 *   file takes the verdicts and decides only what to do with them
 *   ({@link planLeadDistribution}).
 * - **Any number no document states.** The lead caps, the metric window and the
 *   appointment notice are config rows with working defaults (PRD §12 q520,
 *   q523, q527); the Guaranteed program's thresholds have **no default at all**
 *   (q524), so nobody is Guaranteed until an administrator decides what it
 *   takes.
 */

import { z } from 'zod';

import {
  CalendarDateSchema,
  EMPTY_SCHEDULE,
  WeeklyHoursSchema,
  openingWindows,
  localDateOf,
  type CalendarDate,
  type WeeklyHours,
} from './business-hours.js';
import { CoordinatesSchema } from './geo.js';
import { CurrencyCodeSchema, IdSchema, IsoDateTimeSchema } from './primitives.js';

const MS_PER_MINUTE = 60_000;
const MS_PER_HOUR = 60 * MS_PER_MINUTE;
const MS_PER_DAY = 24 * MS_PER_HOUR;

/** The largest amount any money field here accepts, in minor units. */
export const SERVICE_MAX_MINOR = 1_000_000_000_000;

/**
 * A field error a form can put beside its field — the P45 shape
 * (`{ field, code, message }`), so the consumer form maps `answers.<key>` to the
 * question it came from.
 */
export interface ServiceFieldError {
  readonly field: string;
  readonly code: string;
  readonly message: string;
}

/**
 * Every `reason` the services module refuses with (`ServicesRejectedError`).
 *
 * One list, so the API's type and every surface's wording sweep read the same
 * closed set (the `AD_REJECT_REASONS` arrangement, P93a). Two of them —
 * `unconfigured` and `no_timezone` — are 503s, and `AllExceptionsFilter` strips
 * a 5xx of its details (PRD §12 q680), so a client never receives either as a
 * reason; a surface that must tell them apart checks the precondition itself.
 */
export const SERVICES_REJECT_REASONS = [
  'not_found',
  'disabled',
  'invalid',
  'invalid_answers',
  'category_not_eligible',
  'photo_not_owned',
  'invalid_transition',
  'too_many_projects',
  'too_many_sends',
  'nothing_to_send',
  'quote_expired',
  'not_nearby',
  'nearby_full',
  'already_holding',
  'not_accepting',
  'not_eligible',
  'appointments_off',
  'slot_refused',
  'no_timezone',
  'unconfigured',
] as const;
export type ServicesRejectReason = (typeof SERVICES_REJECT_REASONS)[number];

/*
 * ---------------------------------------------------------------------------
 * The dynamic questionnaire (feature map §21 row 1: "dynamic form builder")
 * ---------------------------------------------------------------------------
 */

export const SERVICE_QUESTION_TYPES = [
  'single_choice',
  'multi_choice',
  'text',
  'number',
  'date',
  'yes_no',
] as const;
export const ServiceQuestionTypeSchema = z.enum(SERVICE_QUESTION_TYPES);
export type ServiceQuestionType = z.infer<typeof ServiceQuestionTypeSchema>;

/** A question or option key: stable across edits, so a stored answer keeps its meaning. */
const QuestionKeySchema = z.string().regex(/^[a-z][a-z0-9_]{0,39}$/u);

/** The longest free-text answer when a question sets no `maxLength`. */
export const SERVICE_TEXT_ANSWER_MAX = 2000;

export const ServiceQuestionOptionSchema = z
  .object({ key: QuestionKeySchema, label: z.string().trim().min(1).max(120) })
  .strict();
export type ServiceQuestionOption = z.infer<typeof ServiceQuestionOptionSchema>;

const CHOICE_TYPES: ReadonlySet<ServiceQuestionType> = new Set(['single_choice', 'multi_choice']);

export const ServiceQuestionSchema = z
  .object({
    key: QuestionKeySchema,
    type: ServiceQuestionTypeSchema,
    label: z.string().trim().min(1).max(200),
    help: z.string().trim().min(1).max(500).nullable().default(null),
    required: z.boolean(),
    options: z.array(ServiceQuestionOptionSchema).max(30).nullable().default(null),
    min: z.number().finite().nullable().default(null),
    max: z.number().finite().nullable().default(null),
    maxLength: z.int().min(1).max(SERVICE_TEXT_ANSWER_MAX).nullable().default(null),
  })
  .strict()
  .superRefine((question, context) => {
    const choice = CHOICE_TYPES.has(question.type);
    if (choice && (question.options === null || question.options.length < 2)) {
      context.addIssue({
        code: 'custom',
        path: ['options'],
        message: 'A choice question needs at least two options.',
      });
    }
    if (!choice && question.options !== null) {
      context.addIssue({
        code: 'custom',
        path: ['options'],
        message: 'Only a choice question has options.',
      });
    }
    if (question.options !== null) {
      const keys = question.options.map((option) => option.key);
      if (new Set(keys).size !== keys.length) {
        context.addIssue({
          code: 'custom',
          path: ['options'],
          message: 'Option keys must be unique.',
        });
      }
    }
    if ((question.min !== null || question.max !== null) && question.type !== 'number') {
      context.addIssue({
        code: 'custom',
        path: ['min'],
        message: 'Only a number question has bounds.',
      });
    }
    if (question.min !== null && question.max !== null && question.min > question.max) {
      context.addIssue({ code: 'custom', path: ['max'], message: 'max must not be below min.' });
    }
    if (question.maxLength !== null && question.type !== 'text') {
      context.addIssue({
        code: 'custom',
        path: ['maxLength'],
        message: 'Only a text question has a length.',
      });
    }
  });
export type ServiceQuestion = z.infer<typeof ServiceQuestionSchema>;

export const ServiceQuestionListSchema = z
  .array(ServiceQuestionSchema)
  .max(30)
  .refine((questions) => new Set(questions.map((q) => q.key)).size === questions.length, {
    message: 'Question keys must be unique.',
  });

/** What an administrator writes for one category (`PUT /admin/services/questionnaires/:categoryId`). */
export const ServiceQuestionnaireWriteSchema = z
  .object({ questions: ServiceQuestionListSchema, active: z.boolean() })
  .strict();
export type ServiceQuestionnaireWrite = z.infer<typeof ServiceQuestionnaireWriteSchema>;

/** One category's questionnaire. `version` bumps on every write. */
export const ServiceQuestionnaireSchema = z
  .object({
    id: IdSchema,
    categoryId: IdSchema,
    version: z.int().positive(),
    active: z.boolean(),
    questions: z.array(ServiceQuestionSchema),
    updatedAt: IsoDateTimeSchema,
  })
  .strict();
export type ServiceQuestionnaire = z.infer<typeof ServiceQuestionnaireSchema>;

/** A raw answer as a client sends it. */
export const ServiceAnswerValueSchema = z.union([
  z.string().max(SERVICE_TEXT_ANSWER_MAX),
  z.number().finite(),
  z.boolean(),
  z.array(z.string().max(40)).max(30),
]);
export type ServiceAnswerValue = z.infer<typeof ServiceAnswerValueSchema>;

export const ServiceAnswersSchema = z.record(QuestionKeySchema, ServiceAnswerValueSchema);
export type ServiceAnswers = z.infer<typeof ServiceAnswersSchema>;

export type ServiceAnswersValidation =
  | { readonly ok: true; readonly answers: ServiceAnswers }
  | { readonly ok: false; readonly errors: readonly ServiceFieldError[] };

function answerError(key: string, code: string, message: string): ServiceFieldError {
  return { field: `answers.${key}`, code, message };
}

/**
 * Check a consumer's answers against the questions they were asked.
 *
 * Answers the **normalised** answers — trimmed, deduplicated, with unanswered
 * optional questions dropped — so the row stores exactly what was validated.
 * Every problem is reported rather than the first, because a form fixes them all
 * in one round trip.
 */
export function validateServiceAnswers(
  questions: readonly ServiceQuestion[],
  answers: Readonly<Record<string, unknown>>,
): ServiceAnswersValidation {
  const errors: ServiceFieldError[] = [];
  const normalised: Record<string, ServiceAnswerValue> = {};
  const known = new Set(questions.map((question) => question.key));

  for (const key of Object.keys(answers)) {
    if (!known.has(key)) {
      errors.push(answerError(key, 'unknown_question', 'This form does not ask that question.'));
    }
  }

  for (const question of questions) {
    const raw = answers[question.key];
    const blank =
      raw === undefined ||
      raw === null ||
      (typeof raw === 'string' && raw.trim() === '') ||
      (Array.isArray(raw) && raw.length === 0);
    if (blank) {
      if (question.required) {
        errors.push(answerError(question.key, 'required', `“${question.label}” needs an answer.`));
      }
      continue;
    }
    const outcome = normaliseAnswer(question, raw);
    if (typeof outcome === 'object' && outcome !== null && 'code' in outcome) {
      errors.push(answerError(question.key, outcome.code, outcome.message));
    } else {
      normalised[question.key] = outcome as ServiceAnswerValue;
    }
  }

  return errors.length === 0 ? { ok: true, answers: normalised } : { ok: false, errors };
}

interface AnswerProblem {
  readonly code: string;
  readonly message: string;
}

function normaliseAnswer(
  question: ServiceQuestion,
  raw: unknown,
): ServiceAnswerValue | AnswerProblem {
  const optionKeys = new Set((question.options ?? []).map((option) => option.key));
  switch (question.type) {
    case 'single_choice': {
      if (typeof raw !== 'string') return { code: 'invalid_type', message: 'Choose one option.' };
      const value = raw.trim();
      return optionKeys.has(value)
        ? value
        : { code: 'invalid_option', message: 'That is not one of the options.' };
    }
    case 'multi_choice': {
      if (!Array.isArray(raw) || raw.some((value) => typeof value !== 'string')) {
        return { code: 'invalid_type', message: 'Choose one or more options.' };
      }
      const values = [...new Set((raw as string[]).map((value) => value.trim()))];
      return values.every((value) => optionKeys.has(value))
        ? values
        : { code: 'invalid_option', message: 'That is not one of the options.' };
    }
    case 'text': {
      if (typeof raw !== 'string') return { code: 'invalid_type', message: 'Write an answer.' };
      const value = raw.trim();
      const limit = question.maxLength ?? SERVICE_TEXT_ANSWER_MAX;
      return value.length <= limit
        ? value
        : { code: 'too_long', message: `At most ${limit} characters.` };
    }
    case 'number': {
      if (typeof raw !== 'number' || !Number.isFinite(raw)) {
        return { code: 'invalid_type', message: 'Enter a number.' };
      }
      if (question.min !== null && raw < question.min) {
        return { code: 'out_of_range', message: `At least ${question.min}.` };
      }
      if (question.max !== null && raw > question.max) {
        return { code: 'out_of_range', message: `At most ${question.max}.` };
      }
      return raw;
    }
    case 'date': {
      const parsed = CalendarDateSchema.safeParse(typeof raw === 'string' ? raw.trim() : raw);
      return parsed.success
        ? parsed.data
        : { code: 'invalid_type', message: 'Enter a date as YYYY-MM-DD.' };
    }
    case 'yes_no':
      return typeof raw === 'boolean'
        ? raw
        : { code: 'invalid_type', message: 'Answer yes or no.' };
  }
}

/*
 * ---------------------------------------------------------------------------
 * Projects (feature map §21 rows 1 and 3)
 * ---------------------------------------------------------------------------
 */

export const SERVICE_PROJECT_STATUSES = [
  'draft',
  'open',
  'hired',
  'closed',
  'cancelled',
  'expired',
] as const;
export const ServiceProjectStatusSchema = z.enum(SERVICE_PROJECT_STATUSES);
export type ServiceProjectStatus = z.infer<typeof ServiceProjectStatusSchema>;

/**
 * Feature map §21 row 3's lifecycle — "save, status, hire, close/cancel".
 *
 * `draft` is **save**: a project written and not yet sent. `open` is sent and
 * taking quotes; `hired` names the business the consumer chose; `closed` is done
 * (with or without a hire); `cancelled` is withdrawn; `expired` is an open
 * project nobody closed within `services.lead_rules.projectOpenDays`.
 */
const PROJECT_TRANSITIONS: Readonly<Record<ServiceProjectStatus, readonly ServiceProjectStatus[]>> =
  {
    draft: ['open', 'cancelled'],
    open: ['hired', 'closed', 'cancelled', 'expired'],
    hired: ['closed', 'cancelled'],
    closed: [],
    cancelled: [],
    expired: [],
  };

export function canTransitionServiceProject(
  from: ServiceProjectStatus,
  to: ServiceProjectStatus,
): boolean {
  return PROJECT_TRANSITIONS[from].includes(to);
}

/** A project still in play — the ones that count against a consumer's open limit. */
export const SERVICE_PROJECT_LIVE_STATUSES = [
  'draft',
  'open',
  'hired',
] as const satisfies readonly ServiceProjectStatus[];

export const SERVICE_PROJECT_TIMINGS = ['flexible', 'asap', 'on_date'] as const;
export const ServiceProjectTimingSchema = z.enum(SERVICE_PROJECT_TIMINGS);
export type ServiceProjectTiming = z.infer<typeof ServiceProjectTimingSchema>;

export const ServiceBudgetSchema = z
  .object({
    minMinor: z.int().min(0).max(SERVICE_MAX_MINOR).nullable(),
    maxMinor: z.int().min(0).max(SERVICE_MAX_MINOR).nullable(),
    currency: CurrencyCodeSchema,
  })
  .strict()
  .refine((budget) => budget.minMinor !== null || budget.maxMinor !== null, {
    message: 'A budget names a minimum, a maximum or both.',
  })
  .refine(
    (budget) =>
      budget.minMinor === null || budget.maxMinor === null || budget.minMinor <= budget.maxMinor,
    { message: 'The maximum may not be below the minimum.', path: ['maxMinor'] },
  );
export type ServiceBudget = z.infer<typeof ServiceBudgetSchema>;

/**
 * Where the work is. The coordinates are what Nearby Jobs measures from and
 * are **never shown to a business** — a lead carries the label (a town, a
 * postcode district) the consumer wrote. The API rounds them before storing
 * (`roundServiceCoordinates`), PRD §12 q522.
 */
export const ServiceLocationSchema = z
  .object({
    coordinates: CoordinatesSchema,
    label: z.string().trim().min(1).max(200),
  })
  .strict();
export type ServiceLocation = z.infer<typeof ServiceLocationSchema>;

const roundToThousandths = (value: number): number => Math.round(value * 1000) / 1000;

/** Three decimal places: about 110 m of latitude — a street, not a door. */
export function roundServiceCoordinates(coordinates: { latitude: number; longitude: number }): {
  latitude: number;
  longitude: number;
} {
  return {
    latitude: roundToThousandths(coordinates.latitude),
    longitude: roundToThousandths(coordinates.longitude),
  };
}

const ProjectFieldsSchema = z
  .object({
    categoryId: IdSchema,
    title: z.string().trim().min(1).max(120),
    description: z.string().trim().min(1).max(5000),
    answers: ServiceAnswersSchema.default({}),
    timing: ServiceProjectTimingSchema,
    desiredDate: CalendarDateSchema.nullable().default(null),
    budget: ServiceBudgetSchema.nullable().default(null),
    location: ServiceLocationSchema,
    photoMediaIds: z.array(IdSchema).max(20).default([]),
    nearbyOptIn: z.boolean().default(false),
  })
  .strict();

/** A draft, created or rewritten whole (`POST`/`PUT /me/service-projects`). */
export const ServiceProjectWriteSchema = ProjectFieldsSchema.refine(
  (project) => (project.timing === 'on_date') === (project.desiredDate !== null),
  { message: 'A date is given exactly when the timing is "on_date".', path: ['desiredDate'] },
);
export type ServiceProjectWrite = z.infer<typeof ServiceProjectWriteSchema>;

/**
 * Send a draft — feature map §21 row 2's "send to one / multiple businesses
 * (Nearby Jobs)". Businesses named here get a lead now; `nearbyOptIn` also lets
 * matching businesses nearby find it and ask for one.
 */
export const ServiceProjectSendSchema = z
  .object({
    businessIds: z.array(IdSchema).max(50),
    nearbyOptIn: z.boolean().optional(),
  })
  .strict();
export type ServiceProjectSend = z.infer<typeof ServiceProjectSendSchema>;

/*
 * ---------------------------------------------------------------------------
 * Matching businesses (TASK-321 · `SVC-2`, PRD §12 q1516)
 * ---------------------------------------------------------------------------
 */

/**
 * One business a project could be sent to: filed under the project's category
 * or one above it, within the lead rules' radius of the work, taking leads,
 * and not yet holding one. How far it is, and how it answers — the two things
 * a person choosing between strangers can use.
 */
export const ServiceMatchSchema = z
  .object({
    businessId: IdSchema,
    name: z.string().min(1),
    slug: z.string().min(1),
    /** From the work's rounded point, to one decimal. */
    distanceKm: z.number().nonnegative(),
    /** `null` until the business has answered enough leads to be measured. */
    responseRate: z.number().min(0).max(1).nullable(),
    medianResponseMinutes: z.number().nonnegative().nullable(),
    /**
     * TASK-322 · it paid to be suggested first. It is still a business that
     * could take the request anyway, and it is charged only if the request is
     * delivered to it. Always labelled where it is drawn.
     */
    sponsored: z.boolean(),
  })
  .strict();
export type ServiceMatch = z.infer<typeof ServiceMatchSchema>;

/** A copy of a match with its label, never the caller's own object. */
function labelled<T extends object>(
  match: T,
  sponsored: boolean,
): T & { readonly sponsored: boolean } {
  return Object.assign({}, match, { sponsored });
}

/**
 * TASK-322 · sponsored matches first, in the order the ad server ranked them,
 * then the rest in theirs; nobody twice, and never more than `limit`.
 */
export function withSponsoredFirst<T extends { readonly businessId: string }>(
  ranked: readonly T[],
  sponsoredIds: readonly string[],
  limit: number,
): (T & { readonly sponsored: boolean })[] {
  const byId = new Map(ranked.map((match) => [match.businessId, match]));
  const first = [...new Set(sponsoredIds)].flatMap((id) => {
    const match = byId.get(id);
    return match === undefined ? [] : [labelled(match, true)];
  });
  const promoted = new Set(first.map((match) => match.businessId));
  const rest = ranked
    .filter((match) => !promoted.has(match.businessId))
    .map((match) => labelled(match, false));
  return [...first, ...rest].slice(0, Math.max(0, limit));
}

/** `GET /me/service-projects/:id/matches`. */
export const ServiceMatchListSchema = z
  .object({
    items: z.array(ServiceMatchSchema),
    /** How many more businesses this project may still be sent to directly. */
    remaining: z.int().nonnegative(),
  })
  .strict();
export type ServiceMatchList = z.infer<typeof ServiceMatchListSchema>;

/**
 * The order matches are offered in: the businesses that answer most of their
 * leads first, the faster of two that answer alike, then the nearer, and a
 * business not measured yet after those that are. A total order — the id
 * breaks every tie — so two reads of one project agree.
 */
export function rankServiceMatches<
  T extends {
    readonly businessId: string;
    readonly distanceKm: number;
    readonly responseRate: number | null;
    readonly medianResponseMinutes: number | null;
  },
>(matches: readonly T[]): T[] {
  return matches.toSorted(
    (a, b) =>
      (b.responseRate ?? -1) - (a.responseRate ?? -1) ||
      (a.medianResponseMinutes ?? Number.POSITIVE_INFINITY) -
        (b.medianResponseMinutes ?? Number.POSITIVE_INFINITY) ||
      a.distanceKm - b.distanceKm ||
      (a.businessId < b.businessId ? -1 : a.businessId > b.businessId ? 1 : 0),
  );
}

/*
 * ---------------------------------------------------------------------------
 * Credit for an invalid sponsored lead (TASK-323 · `SVC-2`, PRD §12 q1516)
 * ---------------------------------------------------------------------------
 *
 * A business charged for a lead that could never have been work may ask for
 * its click back — as ad credit, never cash — inside a window, once. The
 * reasons are the ones a business cannot do anything about; "they hired
 * somebody else" and "they never answered" are not among them: a lead is a
 * chance at work, and that chance is what was bought.
 */

export const LEAD_CREDIT_REASONS = [
  'invalid_contact',
  'duplicate',
  'outside_service_area',
  'wrong_service',
] as const;
export const LeadCreditReasonSchema = z.enum(LEAD_CREDIT_REASONS);
export type LeadCreditReason = z.infer<typeof LeadCreditReasonSchema>;

export const LEAD_CREDIT_STATUSES = ['pending', 'approved', 'rejected'] as const;
export const LeadCreditStatusSchema = z.enum(LEAD_CREDIT_STATUSES);
export type LeadCreditStatus = z.infer<typeof LeadCreditStatusSchema>;

/**
 * `services.lead_credit_rules` — how many days after a sponsored lead is
 * delivered its business may ask for the credit. No document states the
 * number (Yelp's terms say 15 days, Google re-assesses over 30, Angi allows
 * 45), so the key has **no default**: until the owner sets it, nothing may be
 * asked for.
 */
export const ServiceLeadCreditRulesSchema = z
  .object({ windowDays: z.int().min(1).max(90) })
  .strict();
export type ServiceLeadCreditRules = z.infer<typeof ServiceLeadCreditRulesSchema>;

/** `POST /businesses/:id/services/leads/:leadId/credit-request`. */
export const LeadCreditRequestWriteSchema = z
  .object({
    reason: LeadCreditReasonSchema,
    note: z.string().trim().min(1).max(500).optional(),
  })
  .strict();
export type LeadCreditRequestWrite = z.infer<typeof LeadCreditRequestWriteSchema>;

export const LeadCreditRequestSchema = z
  .object({
    leadId: IdSchema,
    businessId: IdSchema,
    reason: LeadCreditReasonSchema,
    note: z.string().nullable(),
    status: LeadCreditStatusSchema,
    /** What the credit is for: the click's charge, rounded down to whole minor units. */
    amountMinor: z.int().positive(),
    currency: CurrencyCodeSchema,
    requestedAt: IsoDateTimeSchema,
    decidedAt: IsoDateTimeSchema.nullable(),
    decisionNote: z.string().nullable(),
  })
  .strict();
export type LeadCreditRequest = z.infer<typeof LeadCreditRequestSchema>;

/** `GET /admin/services/lead-credit-requests`. */
export const LeadCreditRequestPageSchema = z
  .object({ items: z.array(LeadCreditRequestSchema), total: z.int().nonnegative() })
  .strict();
export type LeadCreditRequestPage = z.infer<typeof LeadCreditRequestPageSchema>;

/** Why a credit may not be asked for right now. */
export const LEAD_CREDIT_REFUSALS = [
  'not_sponsored',
  'nothing_charged',
  'not_open',
  'window_closed',
  'already_requested',
] as const;
export type LeadCreditRefusal = (typeof LEAD_CREDIT_REFUSALS)[number];

/**
 * `GET /businesses/:id/services/leads/:leadId/sponsorship` — whether this lead
 * came through a sponsored place, and what its business may do about it. Its
 * own read, never a field of the lead: the phone app on devices parses the
 * lead's shape strictly.
 */
export const LeadSponsorshipSchema = z
  .object({
    sponsored: z.boolean(),
    /** `null` when a credit may be asked for; otherwise the rule that refuses it. */
    refusal: z.enum(LEAD_CREDIT_REFUSALS).nullable(),
    /** The last instant a credit may be asked for; `null` when no window is set or it does not apply. */
    requestBy: IsoDateTimeSchema.nullable(),
    request: LeadCreditRequestSchema.nullable(),
  })
  .strict();
export type LeadSponsorship = z.infer<typeof LeadSponsorshipSchema>;

const MS_PER_CREDIT_DAY = 86_400_000;

/**
 * May this lead's business ask for the credit now? `null` is yes. In this
 * order: it was not a sponsored lead; nothing was charged for it (a click
 * worth less than one minor unit cannot be credited); no window is set; a
 * request already exists; the window has closed.
 */
export function leadCreditRefusal(input: {
  readonly sponsoredCostMillis: number | null;
  readonly deliveredAt: Date;
  readonly now: Date;
  readonly rules: ServiceLeadCreditRules | null;
  readonly requested: boolean;
}): LeadCreditRefusal | null {
  if (input.sponsoredCostMillis === null) return 'not_sponsored';
  if (Math.floor(input.sponsoredCostMillis / 1000) < 1) return 'nothing_charged';
  if (input.rules === null) return 'not_open';
  if (input.requested) return 'already_requested';
  const closes = input.deliveredAt.getTime() + input.rules.windowDays * MS_PER_CREDIT_DAY;
  return input.now.getTime() > closes ? 'window_closed' : null;
}

/** When the window closes for a lead; `null` with no window set. */
export function leadCreditDeadline(
  deliveredAt: Date,
  rules: ServiceLeadCreditRules | null,
): Date | null {
  return rules === null
    ? null
    : new Date(deliveredAt.getTime() + rules.windowDays * MS_PER_CREDIT_DAY);
}

/** "Broadcast updates" — one line to every business still quoting. */
export const ServiceProjectBroadcastSchema = z
  .object({ message: z.string().trim().min(1).max(2000) })
  .strict();
export type ServiceProjectBroadcast = z.infer<typeof ServiceProjectBroadcastSchema>;

export const ServiceProjectCloseSchema = z
  .object({ note: z.string().trim().min(1).max(500).optional() })
  .strict();

/*
 * ---------------------------------------------------------------------------
 * Leads (feature map §21 row 3: "Update lead status, mark won")
 * ---------------------------------------------------------------------------
 */

export const SERVICE_LEAD_STATUSES = [
  'new',
  'viewed',
  'quoted',
  'declined',
  'won',
  'lost',
  'cancelled',
] as const;
export const ServiceLeadStatusSchema = z.enum(SERVICE_LEAD_STATUSES);
export type ServiceLeadStatus = z.infer<typeof ServiceLeadStatusSchema>;

/** A lead a business can still act on. */
export const SERVICE_LEAD_OPEN_STATUSES = [
  'new',
  'viewed',
  'quoted',
] as const satisfies readonly ServiceLeadStatus[];

export function isOpenServiceLead(status: ServiceLeadStatus): boolean {
  return (SERVICE_LEAD_OPEN_STATUSES as readonly string[]).includes(status);
}

/**
 * - `viewed` — somebody on the business side opened it;
 * - `quoted` — a quote stands (revising one stays `quoted`);
 * - `declined` — the business passed;
 * - `won` — the consumer hired this business, or the business marked it won
 *   (a hire agreed off the platform, PRD §12 q525);
 * - `lost` — the project was hired elsewhere, closed or expired;
 * - `cancelled` — the consumer withdrew the project.
 */
const LEAD_TRANSITIONS: Readonly<Record<ServiceLeadStatus, readonly ServiceLeadStatus[]>> = {
  new: ['viewed', 'quoted', 'declined', 'won', 'lost', 'cancelled'],
  viewed: ['quoted', 'declined', 'won', 'lost', 'cancelled'],
  quoted: ['quoted', 'declined', 'won', 'lost', 'cancelled'],
  declined: [],
  won: [],
  lost: [],
  cancelled: [],
};

export function canTransitionServiceLead(from: ServiceLeadStatus, to: ServiceLeadStatus): boolean {
  return LEAD_TRANSITIONS[from].includes(to);
}

export const SERVICE_LEAD_SOURCES = ['direct', 'nearby'] as const;
export const ServiceLeadSourceSchema = z.enum(SERVICE_LEAD_SOURCES);
export type ServiceLeadSource = z.infer<typeof ServiceLeadSourceSchema>;

/** How a business first answered — the moment `first_response_at` records. */
export const SERVICE_RESPONSE_KINDS = ['quote', 'message', 'decline'] as const;
export const ServiceResponseKindSchema = z.enum(SERVICE_RESPONSE_KINDS);
export type ServiceResponseKind = z.infer<typeof ServiceResponseKindSchema>;

export const ServiceLeadDeclineSchema = z
  .object({ reason: z.string().trim().min(1).max(500).optional() })
  .strict();

/*
 * ---------------------------------------------------------------------------
 * Lead distribution (feature map §21 row 2: "Matching & lead-distribution rules")
 * ---------------------------------------------------------------------------
 */

export const ServiceLeadRulesSchema = z
  .object({
    /** Businesses one project may be sent to directly. */
    maxBusinessesPerProject: z.int().min(1).max(50),
    /** How far from the work a business may find it in Nearby Jobs. */
    nearbyRadiusKm: z.number().positive().max(500),
    /** Leads Nearby Jobs may add to one project, on top of the direct ones. */
    maxNearbyLeadsPerProject: z.int().min(0).max(50),
    /** How long a sent project stays open before it expires. */
    projectOpenDays: z.int().min(1).max(365),
    /** Drafts, open and hired projects one account may hold at once. */
    maxLiveProjectsPerUser: z.int().min(1).max(100),
    /** Projects one account may send in a UTC day. */
    maxSendsPerDay: z.int().min(1).max(100),
  })
  .strict();
export type ServiceLeadRules = z.infer<typeof ServiceLeadRulesSchema>;

/** PRD §12 q520 — working defaults; no document states a number. */
export const DEFAULT_SERVICE_LEAD_RULES: ServiceLeadRules = {
  maxBusinessesPerProject: 10,
  nearbyRadiusKm: 40,
  maxNearbyLeadsPerProject: 5,
  projectOpenDays: 30,
  maxLiveProjectsPerUser: 10,
  maxSendsPerDay: 5,
};

/**
 * What the API established about one business a consumer named.
 *
 * - `eligible` — accepting requests, and `can('raq')` allowed on its owner's plan;
 * - `not_accepting` — its switch is off (or it never set one);
 * - `not_eligible` — `can('raq')` refused: the flag, the category (`TAX-4`) or the plan;
 * - `not_found` — no such published listing, or nobody owns it to answer;
 * - `own_business` — the consumer works this business's inbox.
 */
export const SERVICE_TARGET_VERDICTS = [
  'eligible',
  'not_accepting',
  'not_eligible',
  'not_found',
  'own_business',
] as const;
export type ServiceTargetVerdict = (typeof SERVICE_TARGET_VERDICTS)[number];

export const SERVICE_DELIVERY_REFUSALS = [
  'not_accepting',
  'not_eligible',
  'not_found',
  'own_business',
  'already_sent',
  'over_limit',
] as const;
export type ServiceDeliveryRefusal = (typeof SERVICE_DELIVERY_REFUSALS)[number];

export interface LeadDistributionInput {
  /** The businesses the consumer named, in their order. */
  readonly requested: readonly string[];
  /** Businesses already holding a lead on this project, direct or nearby. */
  readonly existingDirect: readonly string[];
  readonly existingNearby: readonly string[];
  /** A verdict per requested business; a missing verdict is `not_found`. */
  readonly verdicts: ReadonlyMap<string, ServiceTargetVerdict>;
  readonly rules: Pick<ServiceLeadRules, 'maxBusinessesPerProject'>;
}

export interface LeadDistributionPlan {
  readonly deliver: readonly string[];
  readonly refused: readonly { businessId: string; reason: ServiceDeliveryRefusal }[];
}

/**
 * Who gets a lead when a consumer sends to the businesses they chose.
 *
 * In the consumer's order, each business once: one that already holds a lead
 * is `already_sent` (so a resend adds businesses without duplicating), one the
 * API refused keeps its verdict, and the rest are delivered until
 * `maxBusinessesPerProject` direct leads exist — after which `over_limit`.
 * Nearby leads do not count against the direct cap; they have their own
 * ({@link nearbyClaimAllowed}).
 */
export function planLeadDistribution(input: LeadDistributionInput): LeadDistributionPlan {
  const holding = new Set([...input.existingDirect, ...input.existingNearby]);
  let direct = input.existingDirect.length;
  const deliver: string[] = [];
  const refused: { businessId: string; reason: ServiceDeliveryRefusal }[] = [];
  const seen = new Set<string>();

  for (const businessId of input.requested) {
    if (seen.has(businessId)) continue;
    seen.add(businessId);
    if (holding.has(businessId)) {
      refused.push({ businessId, reason: 'already_sent' });
      continue;
    }
    const verdict = input.verdicts.get(businessId) ?? 'not_found';
    if (verdict !== 'eligible') {
      refused.push({ businessId, reason: verdict });
      continue;
    }
    if (direct >= input.rules.maxBusinessesPerProject) {
      refused.push({ businessId, reason: 'over_limit' });
      continue;
    }
    deliver.push(businessId);
    direct += 1;
  }

  return { deliver, refused };
}

/** May one more business take a Nearby Jobs lead on this project? */
export function nearbyClaimAllowed(input: {
  readonly projectStatus: ServiceProjectStatus;
  readonly nearbyOptIn: boolean;
  readonly nearbyLeads: number;
  readonly rules: Pick<ServiceLeadRules, 'maxNearbyLeadsPerProject'>;
}): boolean {
  return (
    input.projectStatus === 'open' &&
    input.nearbyOptIn &&
    input.nearbyLeads < input.rules.maxNearbyLeadsPerProject
  );
}

/** When a project sent at `openedAt` expires. */
export function serviceProjectExpiry(
  openedAt: Date,
  rules: Pick<ServiceLeadRules, 'projectOpenDays'>,
): Date {
  return new Date(openedAt.getTime() + rules.projectOpenDays * MS_PER_DAY);
}

/*
 * ---------------------------------------------------------------------------
 * Quotes and comparison (feature map §21 row 2: "comparison engine")
 * ---------------------------------------------------------------------------
 */

/**
 * - `fixed` — one price for the job;
 * - `range` — from `amountMinor` to `maxAmountMinor`;
 * - `hourly` — `amountMinor` an hour;
 * - `on_site` — no price until somebody has seen the job.
 */
export const SERVICE_QUOTE_PRICE_TYPES = ['fixed', 'range', 'hourly', 'on_site'] as const;
export const ServiceQuotePriceTypeSchema = z.enum(SERVICE_QUOTE_PRICE_TYPES);
export type ServiceQuotePriceType = z.infer<typeof ServiceQuotePriceTypeSchema>;

export const ServiceQuoteWriteSchema = z
  .object({
    priceType: ServiceQuotePriceTypeSchema,
    amountMinor: z.int().positive().max(SERVICE_MAX_MINOR).nullable().default(null),
    maxAmountMinor: z.int().positive().max(SERVICE_MAX_MINOR).nullable().default(null),
    currency: CurrencyCodeSchema.nullable().default(null),
    /** Feature map §21 row 2's "availability": the earliest the business can start. */
    earliestStart: CalendarDateSchema.nullable().default(null),
    availabilityNote: z.string().trim().min(1).max(500).nullable().default(null),
    message: z.string().trim().min(1).max(2000),
  })
  .strict()
  .superRefine((quote, context) => {
    const priced = quote.priceType !== 'on_site';
    if (priced && (quote.amountMinor === null || quote.currency === null)) {
      context.addIssue({
        code: 'custom',
        path: ['amountMinor'],
        message: 'A priced quote names an amount and a currency.',
      });
    }
    if (!priced && (quote.amountMinor !== null || quote.maxAmountMinor !== null)) {
      context.addIssue({
        code: 'custom',
        path: ['amountMinor'],
        message: 'An on-site quote carries no amount.',
      });
    }
    if ((quote.priceType === 'range') !== (quote.maxAmountMinor !== null)) {
      context.addIssue({
        code: 'custom',
        path: ['maxAmountMinor'],
        message: 'A range quote, and only a range quote, has a maximum.',
      });
    }
    if (
      quote.priceType === 'range' &&
      quote.amountMinor !== null &&
      quote.maxAmountMinor !== null &&
      quote.maxAmountMinor < quote.amountMinor
    ) {
      context.addIssue({
        code: 'custom',
        path: ['maxAmountMinor'],
        message: 'The maximum may not be below the minimum.',
      });
    }
  });
export type ServiceQuoteWrite = z.infer<typeof ServiceQuoteWriteSchema>;

export const ServiceQuoteSchema = z
  .object({
    id: IdSchema,
    leadId: IdSchema,
    businessId: IdSchema,
    priceType: ServiceQuotePriceTypeSchema,
    amountMinor: z.int().nullable(),
    maxAmountMinor: z.int().nullable(),
    currency: CurrencyCodeSchema.nullable(),
    earliestStart: CalendarDateSchema.nullable(),
    availabilityNote: z.string().nullable(),
    message: z.string(),
    revision: z.int().positive(),
    validUntil: IsoDateTimeSchema,
    expired: z.boolean(),
    createdAt: IsoDateTimeSchema,
    updatedAt: IsoDateTimeSchema,
  })
  .strict();
export type ServiceQuote = z.infer<typeof ServiceQuoteSchema>;

/** One quote as the comparison reads it. */
export interface ComparableQuote {
  readonly leadId: string;
  readonly priceType: ServiceQuotePriceType;
  readonly amountMinor: number | null;
  readonly currency: string | null;
  readonly earliestStart: CalendarDate | null;
  readonly validUntil: Date;
  /** Minutes from the lead reaching the business to its first answer. */
  readonly responseMinutes: number | null;
}

export const SERVICE_QUOTE_BADGES = ['lowest_price', 'earliest_start', 'fastest_response'] as const;
export const ServiceQuoteBadgeSchema = z.enum(SERVICE_QUOTE_BADGES);
export type ServiceQuoteBadge = z.infer<typeof ServiceQuoteBadgeSchema>;

export interface RankedQuote {
  readonly leadId: string;
  readonly rank: number;
  readonly comparablePriceMinor: number | null;
  readonly expired: boolean;
  readonly badges: readonly ServiceQuoteBadge[];
}

/**
 * A price two quotes can be compared on: a fixed price, or a range's lower
 * bound, **in the project's currency**. An hourly rate is not a price for the
 * job and an on-site quote has none, so neither is compared — they are listed
 * after the ones that are, never ranked as if they were cheap.
 */
export function comparablePriceMinor(
  quote: ComparableQuote,
  currency: string | null,
): number | null {
  if (quote.amountMinor === null) return null;
  if (quote.priceType !== 'fixed' && quote.priceType !== 'range') return null;
  if (currency !== null && quote.currency !== currency) return null;
  return quote.amountMinor;
}

function compareNullable(left: number | string | null, right: number | string | null): number {
  if (left === right) return 0;
  if (left === null) return 1;
  if (right === null) return -1;
  return left < right ? -1 : 1;
}

/**
 * Rank a project's quotes for the consumer (feature map §21 row 2, "compare
 * quotes").
 *
 * A total order, independent of the order the quotes arrive in: live quotes
 * before expired ones, a comparable price before none, cheaper first, then
 * the earliest start, then the fastest response, then the lead id. Badges mark
 * the **live** quotes that are best on each of the three axes — every one that
 * ties, since "one of two cheapest" is still the cheapest.
 */
export function compareQuotes(
  quotes: readonly ComparableQuote[],
  projectCurrency: string | null,
  now: Date,
): RankedQuote[] {
  const rows = quotes.map((quote) => ({
    quote,
    price: comparablePriceMinor(quote, projectCurrency),
    expired: quote.validUntil.getTime() <= now.getTime(),
  }));

  const live = rows.filter((row) => !row.expired);
  const lowest = minimum(live.map((row) => row.price));
  const earliest = minimum(live.map((row) => row.quote.earliestStart));
  const fastest = minimum(live.map((row) => row.quote.responseMinutes));

  const sorted = rows.toSorted(
    (left, right) =>
      Number(left.expired) - Number(right.expired) ||
      compareNullable(left.price, right.price) ||
      compareNullable(left.quote.earliestStart, right.quote.earliestStart) ||
      compareNullable(left.quote.responseMinutes, right.quote.responseMinutes) ||
      (left.quote.leadId < right.quote.leadId
        ? -1
        : left.quote.leadId > right.quote.leadId
          ? 1
          : 0),
  );

  return sorted.map((row, index) => {
    const badges: ServiceQuoteBadge[] = [];
    if (!row.expired) {
      if (lowest !== null && row.price === lowest) badges.push('lowest_price');
      if (earliest !== null && row.quote.earliestStart === earliest) badges.push('earliest_start');
      if (fastest !== null && row.quote.responseMinutes === fastest)
        badges.push('fastest_response');
    }
    return {
      leadId: row.quote.leadId,
      rank: index + 1,
      comparablePriceMinor: row.price,
      expired: row.expired,
      badges,
    };
  });
}

function minimum<T extends number | string>(values: readonly (T | null)[]): T | null {
  let best: T | null = null;
  for (const value of values) {
    if (value === null) continue;
    if (best === null || value < best) best = value;
  }
  return best;
}

/** When a quote written at `at` stops being hireable (`quote.expiry_days`). */
export function serviceQuoteValidUntil(at: Date, expiryDays: number): Date {
  return new Date(at.getTime() + expiryDays * MS_PER_DAY);
}

/*
 * ---------------------------------------------------------------------------
 * Response metrics and the Guaranteed program (feature map §21 row 4)
 * ---------------------------------------------------------------------------
 */

export const ServiceMetricsRulesSchema = z
  .object({
    /** The trailing window the figures are measured over. */
    windowDays: z.int().min(1).max(365),
    /** A lead younger than this with no answer yet is not counted against the rate. */
    graceHours: z
      .int()
      .min(1)
      .max(24 * 14),
    /** Below this many counted leads the figures are withheld as too few to mean anything. */
    minLeads: z.int().min(1).max(1000),
  })
  .strict();
export type ServiceMetricsRules = z.infer<typeof ServiceMetricsRulesSchema>;

/** PRD §12 q523 — working defaults. */
export const DEFAULT_SERVICE_METRICS_RULES: ServiceMetricsRules = {
  windowDays: 90,
  graceHours: 24,
  minLeads: 3,
};

export interface MetricsLead {
  readonly deliveredAt: Date;
  readonly firstResponseAt: Date | null;
}

export interface ResponseMetrics {
  /** Leads delivered inside the window. */
  readonly leads: number;
  /** Those the rate counts: answered, or older than the grace period. */
  readonly counted: number;
  readonly responded: number;
  /** `responded / counted`, or null below `minLeads`. */
  readonly responseRate: number | null;
  /** Median minutes to the first answer, or null below `minLeads`. */
  readonly medianResponseMinutes: number | null;
  readonly enoughData: boolean;
}

/**
 * Response time and response rate, derived from the leads alone.
 *
 * **Recomputed, never incremented** (the P64 rule): the same rows always give
 * the same figures, so the dashboard, the business page and the Guaranteed
 * check cannot disagree. A lead still inside its grace period with no answer
 * is left out rather than counted as ignored — a business is not penalised for
 * a request that arrived ten minutes ago.
 */
export function computeResponseMetrics(
  leads: readonly MetricsLead[],
  now: Date,
  rules: ServiceMetricsRules,
): ResponseMetrics {
  const since = now.getTime() - rules.windowDays * MS_PER_DAY;
  const graceEdge = now.getTime() - rules.graceHours * MS_PER_HOUR;

  const population = leads.filter((lead) => {
    const at = lead.deliveredAt.getTime();
    return at > since && at <= now.getTime();
  });
  const counted = population.filter(
    (lead) => lead.firstResponseAt !== null || lead.deliveredAt.getTime() <= graceEdge,
  );
  const minutes = counted
    .filter((lead) => lead.firstResponseAt !== null)
    .map((lead) =>
      Math.max(
        0,
        ((lead.firstResponseAt as Date).getTime() - lead.deliveredAt.getTime()) / MS_PER_MINUTE,
      ),
    )
    .toSorted((left, right) => left - right);

  const enoughData = counted.length >= rules.minLeads;
  return {
    leads: population.length,
    counted: counted.length,
    responded: minutes.length,
    responseRate: enoughData ? minutes.length / counted.length : null,
    medianResponseMinutes: enoughData && minutes.length > 0 ? Math.round(median(minutes)) : null,
    enoughData,
  };
}

function median(sorted: readonly number[]): number {
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? (sorted[middle] as number)
    : ((sorted[middle - 1] as number) + (sorted[middle] as number)) / 2;
}

/**
 * What the Guaranteed program asks of a business. **No default** (PRD §12
 * q524): feature map §21 names "guarantee rules" and no document states one,
 * so nobody qualifies until an administrator writes them.
 */
export const ServiceGuaranteeRulesSchema = z
  .object({
    minCountedLeads: z.int().min(1).max(10_000),
    minResponseRate: z.number().min(0).max(1),
    maxMedianResponseMinutes: z
      .int()
      .min(1)
      .max(60 * 24 * 14),
  })
  .strict();
export type ServiceGuaranteeRules = z.infer<typeof ServiceGuaranteeRulesSchema>;

export const SERVICE_GUARANTEE_STATUSES = ['unconfigured', 'qualified', 'not_qualified'] as const;
export const ServiceGuaranteeStatusSchema = z.enum(SERVICE_GUARANTEE_STATUSES);
export type ServiceGuaranteeStatus = z.infer<typeof ServiceGuaranteeStatusSchema>;

export const SERVICE_GUARANTEE_UNMET = ['too_few_leads', 'response_rate', 'response_time'] as const;
export const ServiceGuaranteeUnmetSchema = z.enum(SERVICE_GUARANTEE_UNMET);
export type ServiceGuaranteeUnmet = z.infer<typeof ServiceGuaranteeUnmetSchema>;

export interface ServiceGuaranteeStanding {
  readonly status: ServiceGuaranteeStatus;
  readonly unmet: readonly ServiceGuaranteeUnmet[];
}

/** Does this business meet the program's rules right now? Every unmet rule is named. */
export function guaranteeStanding(
  metrics: ResponseMetrics,
  rules: ServiceGuaranteeRules | undefined,
): ServiceGuaranteeStanding {
  if (rules === undefined) return { status: 'unconfigured', unmet: [] };
  const unmet: ServiceGuaranteeUnmet[] = [];
  if (metrics.counted < rules.minCountedLeads) unmet.push('too_few_leads');
  if (metrics.counted === 0 || metrics.responded / metrics.counted < rules.minResponseRate) {
    unmet.push('response_rate');
  }
  const minutes = metrics.responded === 0 ? null : metrics.medianResponseMinutes;
  if (minutes === null || minutes > rules.maxMedianResponseMinutes) unmet.push('response_time');
  return { status: unmet.length === 0 ? 'qualified' : 'not_qualified', unmet };
}

export const ServiceMetricsSchema = z
  .object({
    businessId: IdSchema,
    windowDays: z.int().positive(),
    leads: z.int().min(0),
    counted: z.int().min(0),
    responded: z.int().min(0),
    responseRate: z.number().min(0).max(1).nullable(),
    medianResponseMinutes: z.int().min(0).nullable(),
    enoughData: z.boolean(),
    /** Feature map §21's "AI scoring" — null until a scorer exists (PRD §12 q526). */
    qualityScore: z.number().min(0).max(1).nullable(),
    guarantee: z
      .object({ status: ServiceGuaranteeStatusSchema, unmet: z.array(ServiceGuaranteeUnmetSchema) })
      .strict(),
  })
  .strict();
export type ServiceMetrics = z.infer<typeof ServiceMetricsSchema>;

/*
 * ---------------------------------------------------------------------------
 * AI service suggestion (feature map §21 row 1: "classifier")
 * ---------------------------------------------------------------------------
 */

export const ServiceSuggestRequestSchema = z
  .object({ description: z.string().trim().min(3).max(5000) })
  .strict();
export type ServiceSuggestRequest = z.infer<typeof ServiceSuggestRequestSchema>;

export const SERVICE_SUGGESTION_SOURCES = ['ai', 'taxonomy'] as const;

export const ServiceSuggestionSchema = z
  .object({
    categoryId: IdSchema,
    name: z.string(),
    confidence: z.number().min(0).max(1),
    source: z.enum(SERVICE_SUGGESTION_SOURCES),
  })
  .strict();
export type ServiceSuggestion = z.infer<typeof ServiceSuggestionSchema>;

export const ServiceSuggestionsSchema = z
  .object({ suggestions: z.array(ServiceSuggestionSchema), aiAvailable: z.boolean() })
  .strict();
export type ServiceSuggestions = z.infer<typeof ServiceSuggestionsSchema>;

export interface SuggestableCategory {
  readonly id: string;
  readonly name: string;
  readonly synonyms: readonly string[];
}

/** Lower-cased words of three letters or more, accents folded. */
function wordsOf(text: string): Set<string> {
  return new Set(
    text
      .normalize('NFKD')
      .replaceAll(/\p{Diacritic}/gu, '')
      .toLowerCase()
      .split(/[^\p{L}\p{N}]+/u)
      .filter((word) => word.length >= 3),
  );
}

/**
 * The fallback classifier: which categories' names and synonyms appear in the
 * description. Deterministic and cheap, and what answers when no model is
 * configured or it cannot answer in time. Confidence is the share of a
 * category's best-matching term's words found in the description.
 */
export function suggestCategoriesByText(
  description: string,
  categories: readonly SuggestableCategory[],
  limit: number,
): { categoryId: string; confidence: number }[] {
  const words = wordsOf(description);
  const scored: { categoryId: string; confidence: number }[] = [];
  for (const category of categories) {
    let best = 0;
    for (const term of [category.name, ...category.synonyms]) {
      const termWords = [...wordsOf(term)];
      if (termWords.length === 0) continue;
      const hits = termWords.filter((word) => words.has(word)).length;
      best = Math.max(best, hits / termWords.length);
    }
    if (best > 0) scored.push({ categoryId: category.id, confidence: best });
  }
  return scored
    .toSorted(
      (left, right) =>
        right.confidence - left.confidence ||
        (left.categoryId < right.categoryId ? -1 : left.categoryId > right.categoryId ? 1 : 0),
    )
    .slice(0, Math.max(0, limit));
}

const AiSuggestionOutputSchema = z.object({
  suggestions: z
    .array(z.object({ categoryId: z.string(), confidence: z.number().min(0).max(1) }))
    .max(20),
});

/**
 * Read a model's answer: `{"suggestions":[{"categoryId","confidence"}]}`,
 * keeping only ids the caller offered. Anything else — prose, an invented id,
 * a malformed number — is no suggestion, never an error.
 */
export function parseAiServiceSuggestions(
  text: string,
  allowed: ReadonlySet<string>,
  limit: number,
): { categoryId: string; confidence: number }[] {
  let json: unknown;
  try {
    const start = text.indexOf('{');
    const end = text.lastIndexOf('}');
    if (start < 0 || end < start) return [];
    json = JSON.parse(text.slice(start, end + 1));
  } catch {
    return [];
  }
  const parsed = AiSuggestionOutputSchema.safeParse(json);
  if (!parsed.success) return [];
  const seen = new Set<string>();
  return parsed.data.suggestions
    .filter((item) => {
      if (!allowed.has(item.categoryId) || seen.has(item.categoryId)) return false;
      seen.add(item.categoryId);
      return true;
    })
    .toSorted((left, right) => right.confidence - left.confidence)
    .slice(0, Math.max(0, limit));
}

/*
 * ---------------------------------------------------------------------------
 * Business settings and appointments (feature map §21 row 5)
 * ---------------------------------------------------------------------------
 */

/**
 * - `off` — no appointments;
 * - `booking_url` — the business books elsewhere; the button opens its link;
 * - `jeiger` — JEIGER's own calendar: weekly windows, a slot length, requests
 *   the business confirms.
 *
 * These are the provider registry's keys (`APPOINTMENT_PROVIDERS` in the API):
 * a calendar integration (Google, Calendly…) is a further key, PRD §12 q528.
 */
export const APPOINTMENT_MODES = ['off', 'booking_url', 'jeiger'] as const;
export const AppointmentModeSchema = z.enum(APPOINTMENT_MODES);
export type AppointmentMode = z.infer<typeof AppointmentModeSchema>;

export const AppointmentSettingsSchema = z
  .object({
    mode: AppointmentModeSchema,
    bookingUrl: z
      .url({ protocol: /^https$/u })
      .max(500)
      .nullable()
      .default(null),
    slotMinutes: z.int().min(15).max(480).multipleOf(5).nullable().default(null),
    windows: WeeklyHoursSchema.default({}),
  })
  .strict()
  .superRefine((settings, context) => {
    if (settings.mode === 'booking_url' && settings.bookingUrl === null) {
      context.addIssue({
        code: 'custom',
        path: ['bookingUrl'],
        message: 'Booking elsewhere needs the https link to book at.',
      });
    }
    if (settings.mode === 'jeiger' && settings.slotMinutes === null) {
      context.addIssue({
        code: 'custom',
        path: ['slotMinutes'],
        message: 'JEIGER’s calendar needs a slot length.',
      });
    }
  });
export type AppointmentSettings = z.infer<typeof AppointmentSettingsSchema>;

export const ServiceSettingsWriteSchema = z
  .object({
    /** Take Request-a-Quote leads at all. */
    acceptingLeads: z.boolean(),
    /** Browse and claim Nearby Jobs. */
    nearbyJobs: z.boolean(),
    appointments: AppointmentSettingsSchema,
  })
  .strict();
export type ServiceSettingsWrite = z.infer<typeof ServiceSettingsWriteSchema>;

export const ServiceSettingsSchema = z
  .object({
    businessId: IdSchema,
    acceptingLeads: z.boolean(),
    nearbyJobs: z.boolean(),
    appointments: AppointmentSettingsSchema,
    updatedAt: IsoDateTimeSchema.nullable(),
  })
  .strict();
export type ServiceSettings = z.infer<typeof ServiceSettingsSchema>;

/** A business that never wrote settings takes nothing. */
export const DEFAULT_SERVICE_SETTINGS: ServiceSettingsWrite = {
  acceptingLeads: false,
  nearbyJobs: false,
  appointments: { mode: 'off', bookingUrl: null, slotMinutes: null, windows: {} },
};

export const AppointmentRulesSchema = z
  .object({
    /** The soonest a slot may start after the request is made. */
    minNoticeMinutes: z
      .int()
      .min(0)
      .max(60 * 24 * 14),
    /** The furthest ahead a slot may be requested. */
    maxDaysAhead: z.int().min(1).max(365),
  })
  .strict();
export type AppointmentRules = z.infer<typeof AppointmentRulesSchema>;

/** PRD §12 q527 — working defaults. */
export const DEFAULT_APPOINTMENT_RULES: AppointmentRules = {
  minNoticeMinutes: 60,
  maxDaysAhead: 60,
};

export const APPOINTMENT_STATUSES = [
  'requested',
  'confirmed',
  'declined',
  'cancelled',
  'completed',
] as const;
export const AppointmentStatusSchema = z.enum(APPOINTMENT_STATUSES);
export type AppointmentStatus = z.infer<typeof AppointmentStatusSchema>;

/** A requested or confirmed appointment holds its slot. */
export const APPOINTMENT_HOLDING_STATUSES = [
  'requested',
  'confirmed',
] as const satisfies readonly AppointmentStatus[];

const APPOINTMENT_TRANSITIONS: Readonly<Record<AppointmentStatus, readonly AppointmentStatus[]>> = {
  requested: ['confirmed', 'declined', 'cancelled'],
  confirmed: ['cancelled', 'completed'],
  declined: [],
  cancelled: [],
  completed: [],
};

export function canTransitionAppointment(from: AppointmentStatus, to: AppointmentStatus): boolean {
  return APPOINTMENT_TRANSITIONS[from].includes(to);
}

export const AppointmentRequestSchema = z
  .object({
    startsAt: IsoDateTimeSchema,
    /** The lead this appointment is about, when it came from a quote. */
    leadId: IdSchema.nullable().default(null),
    note: z.string().trim().min(1).max(500).nullable().default(null),
  })
  .strict();
export type AppointmentRequest = z.infer<typeof AppointmentRequestSchema>;

export const APPOINTMENT_DECISIONS = ['confirm', 'decline', 'cancel', 'complete'] as const;
export const AppointmentDecisionSchema = z.enum(APPOINTMENT_DECISIONS);
export type AppointmentDecision = z.infer<typeof AppointmentDecisionSchema>;

export const APPOINTMENT_DECISION_STATUS: Readonly<Record<AppointmentDecision, AppointmentStatus>> =
  {
    confirm: 'confirmed',
    decline: 'declined',
    cancel: 'cancelled',
    complete: 'completed',
  };

export const AppointmentSchema = z
  .object({
    id: IdSchema,
    businessId: IdSchema,
    userId: IdSchema.nullable(),
    leadId: IdSchema.nullable(),
    startsAt: IsoDateTimeSchema,
    endsAt: IsoDateTimeSchema,
    status: AppointmentStatusSchema,
    note: z.string().nullable(),
    createdAt: IsoDateTimeSchema,
    updatedAt: IsoDateTimeSchema,
  })
  .strict();
export type Appointment = z.infer<typeof AppointmentSchema>;

/** `GET /businesses/:id/services/appointments` and `GET /me/appointments`. */
export const AppointmentListSchema = z
  .object({ items: z.array(AppointmentSchema), total: z.int().min(0) })
  .strict();
export type AppointmentList = z.infer<typeof AppointmentListSchema>;

export const AppointmentOptionsSchema = z
  .object({
    mode: AppointmentModeSchema,
    bookingUrl: z.string().nullable(),
    slotMinutes: z.int().nullable(),
    timezone: z.string().nullable(),
    slots: z.array(IsoDateTimeSchema),
  })
  .strict();
export type AppointmentOptions = z.infer<typeof AppointmentOptionsSchema>;

export interface SlotInterval {
  readonly start: Date;
  readonly end: Date;
}

export interface SlotContext {
  readonly windows: WeeklyHours;
  readonly timezone: string;
  readonly slotMinutes: number;
  readonly rules: AppointmentRules;
  /** Intervals already held (requested or confirmed). */
  readonly taken: readonly SlotInterval[];
  readonly now: Date;
}

export const APPOINTMENT_SLOT_REFUSALS = [
  'too_soon',
  'too_far',
  'not_in_window',
  'misaligned',
  'taken',
] as const;
export type AppointmentSlotRefusal = (typeof APPOINTMENT_SLOT_REFUSALS)[number];

function overlaps(left: SlotInterval, right: SlotInterval): boolean {
  return left.start.getTime() < right.end.getTime() && right.start.getTime() < left.end.getTime();
}

/**
 * Every bookable slot start from `now` to `maxDaysAhead`, earliest first.
 *
 * Slots are laid from each window's opening in steps of `slotMinutes`, and a
 * slot must end inside its window. The windows are read in the **business's**
 * zone through the hours engine's own `openingWindows`, so a DST week lays the
 * slots at the same wall-clock times.
 */
export function appointmentSlots(context: SlotContext): Date[] {
  const schedule = { ...EMPTY_SCHEDULE, weekly: context.windows };
  // One day early, because an overnight window opened yesterday may still be running.
  const from = localDateOf(context.timezone, new Date(context.now.getTime() - MS_PER_DAY));
  const windows = openingWindows(schedule, context.timezone, from, context.rules.maxDaysAhead + 2);
  const step = context.slotMinutes * MS_PER_MINUTE;
  const earliest = context.now.getTime() + context.rules.minNoticeMinutes * MS_PER_MINUTE;
  const latest = context.now.getTime() + context.rules.maxDaysAhead * MS_PER_DAY;

  const slots: Date[] = [];
  for (const window of windows) {
    for (
      let start = window.opensAt.getTime();
      start + step <= window.closesAt.getTime();
      start += step
    ) {
      if (start < earliest || start > latest) continue;
      const slot = { start: new Date(start), end: new Date(start + step) };
      if (context.taken.some((held) => overlaps(held, slot))) continue;
      slots.push(slot.start);
    }
  }
  return [...new Map(slots.map((slot) => [slot.getTime(), slot])).values()].toSorted(
    (left, right) => left.getTime() - right.getTime(),
  );
}

/** Why this start cannot be booked, or null when it can. The first reason that applies. */
export function appointmentSlotRefusal(
  start: Date,
  context: SlotContext,
): AppointmentSlotRefusal | null {
  const step = context.slotMinutes * MS_PER_MINUTE;
  if (start.getTime() < context.now.getTime() + context.rules.minNoticeMinutes * MS_PER_MINUTE) {
    return 'too_soon';
  }
  if (start.getTime() > context.now.getTime() + context.rules.maxDaysAhead * MS_PER_DAY) {
    return 'too_far';
  }
  const schedule = { ...EMPTY_SCHEDULE, weekly: context.windows };
  const from = localDateOf(context.timezone, new Date(start.getTime() - MS_PER_DAY));
  const window = openingWindows(schedule, context.timezone, from, 3).find(
    (candidate) =>
      candidate.opensAt.getTime() <= start.getTime() &&
      start.getTime() + step <= candidate.closesAt.getTime(),
  );
  if (window === undefined) return 'not_in_window';
  if ((start.getTime() - window.opensAt.getTime()) % step !== 0) return 'misaligned';
  const slot = { start, end: new Date(start.getTime() + step) };
  if (context.taken.some((held) => overlaps(held, slot))) return 'taken';
  return null;
}

/*
 * ---------------------------------------------------------------------------
 * Wire shapes
 * ---------------------------------------------------------------------------
 */

const ProjectCoreSchema = z.object({
  id: IdSchema,
  categoryId: IdSchema,
  status: ServiceProjectStatusSchema,
  title: z.string(),
  description: z.string(),
  timing: ServiceProjectTimingSchema,
  desiredDate: CalendarDateSchema.nullable(),
  budget: ServiceBudgetSchema.nullable(),
  locationLabel: z.string(),
  answers: ServiceAnswersSchema,
  /** The questions as they were when the project was written — the answers' meaning. */
  questions: z.array(ServiceQuestionSchema),
  photoMediaIds: z.array(IdSchema),
});

/** The consumer's own project. */
export const ServiceProjectSchema = ProjectCoreSchema.extend({
  coordinates: CoordinatesSchema,
  nearbyOptIn: z.boolean(),
  hiredLeadId: IdSchema.nullable(),
  openedAt: IsoDateTimeSchema.nullable(),
  expiresAt: IsoDateTimeSchema.nullable(),
  closedAt: IsoDateTimeSchema.nullable(),
  leadCount: z.int().min(0),
  createdAt: IsoDateTimeSchema,
  updatedAt: IsoDateTimeSchema,
}).strict();
export type ServiceProject = z.infer<typeof ServiceProjectSchema>;

/** A lead as the consumer sees it: a business, its answer, its thread. */
export const ServiceProjectLeadSchema = z
  .object({
    id: IdSchema,
    businessId: IdSchema,
    businessName: z.string().nullable(),
    source: ServiceLeadSourceSchema,
    status: ServiceLeadStatusSchema,
    conversationId: IdSchema.nullable(),
    deliveredAt: IsoDateTimeSchema,
    firstResponseAt: IsoDateTimeSchema.nullable(),
    quote: ServiceQuoteSchema.nullable(),
  })
  .strict();
export type ServiceProjectLead = z.infer<typeof ServiceProjectLeadSchema>;

export const ServiceQuoteComparisonSchema = z
  .object({
    currency: CurrencyCodeSchema.nullable(),
    items: z.array(
      z
        .object({
          rank: z.int().positive(),
          lead: ServiceProjectLeadSchema,
          comparablePriceMinor: z.int().nullable(),
          expired: z.boolean(),
          badges: z.array(ServiceQuoteBadgeSchema),
        })
        .strict(),
    ),
  })
  .strict();
export type ServiceQuoteComparison = z.infer<typeof ServiceQuoteComparisonSchema>;

/**
 * A lead as the business sees it. The project's coordinates are not here:
 * the label is what the consumer chose to tell a business.
 */
export const ServiceLeadSchema = z
  .object({
    id: IdSchema,
    businessId: IdSchema,
    source: ServiceLeadSourceSchema,
    status: ServiceLeadStatusSchema,
    conversationId: IdSchema.nullable(),
    deliveredAt: IsoDateTimeSchema,
    viewedAt: IsoDateTimeSchema.nullable(),
    firstResponseAt: IsoDateTimeSchema.nullable(),
    respondedVia: ServiceResponseKindSchema.nullable(),
    declineReason: z.string().nullable(),
    project: ProjectCoreSchema.extend({ openedAt: IsoDateTimeSchema.nullable() }).strict(),
    quote: ServiceQuoteSchema.nullable(),
  })
  .strict();
export type ServiceLead = z.infer<typeof ServiceLeadSchema>;

/** `GET /businesses/:id/services/leads` — a page of leads, newest first. */
export const ServiceLeadListSchema = z
  .object({ items: z.array(ServiceLeadSchema), total: z.int().min(0) })
  .strict();
export type ServiceLeadList = z.infer<typeof ServiceLeadListSchema>;

/** A project a business may find in Nearby Jobs — no answers, no photos, no person. */
export const NearbyJobSchema = z
  .object({
    projectId: IdSchema,
    categoryId: IdSchema,
    title: z.string(),
    description: z.string(),
    timing: ServiceProjectTimingSchema,
    desiredDate: CalendarDateSchema.nullable(),
    budget: ServiceBudgetSchema.nullable(),
    locationLabel: z.string(),
    distanceKm: z.number().min(0),
    openedAt: IsoDateTimeSchema,
    leadsRemaining: z.int().min(0),
  })
  .strict();
export type NearbyJob = z.infer<typeof NearbyJobSchema>;

/** `GET /businesses/:id/services/nearby-jobs` — nearest first, no total (P80). */
export const NearbyJobListSchema = z.object({ items: z.array(NearbyJobSchema) }).strict();
export type NearbyJobList = z.infer<typeof NearbyJobListSchema>;

export const ServiceDeliveryResultSchema = z
  .object({
    project: ServiceProjectSchema,
    delivered: z.array(IdSchema),
    refused: z.array(
      z.object({ businessId: IdSchema, reason: z.enum(SERVICE_DELIVERY_REFUSALS) }).strict(),
    ),
  })
  .strict();
export type ServiceDeliveryResult = z.infer<typeof ServiceDeliveryResultSchema>;

/** What `/admin/services/rules` explains — every figure as the config ladder resolves it. */
export const ServiceRulesViewSchema = z
  .object({
    leadRules: ServiceLeadRulesSchema,
    metricsRules: ServiceMetricsRulesSchema,
    guaranteeRules: ServiceGuaranteeRulesSchema.nullable(),
    appointmentRules: AppointmentRulesSchema,
    quoteExpiryDays: z.int().positive(),
    suggestPromptKey: z.string(),
    flagKey: z.literal('services'),
    featureKey: z.literal('raq'),
    leadPermission: z.literal('permission.inbox.manage'),
  })
  .strict();
export type ServiceRulesView = z.infer<typeof ServiceRulesViewSchema>;
