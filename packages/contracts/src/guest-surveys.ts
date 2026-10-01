/**
 * The guest experience survey — `REV-3` (feature map §16 row 8; P85d, ADR-102).
 *
 * > "Guest experience survey (food/drinks/service/staff/NPS/custom questions,
 * > SMS delivery, AI sentiment/summary) | Answer | View dashboard | Survey
 * > templates, question library, model settings"
 *
 * Read the three columns as written and the shape follows. A **guest** answers;
 * a **business** reads a dashboard and authors nothing; the **Super Admin**
 * owns the template and the question library. So the questions are a config row
 * (`survey.template`, region-scoped) rather than a per-business setting, and
 * there is no business-side editor to build — inventing one would be inventing
 * a requirement.
 *
 * What lives here is everything two surfaces could otherwise decide
 * differently: which aspects exist, what a valid answer is, how the figures are
 * arrived at, and what a model is allowed to have said. The service locks,
 * reads rows, asks these functions, writes and announces — `reservations.ts`'s
 * arrangement.
 *
 * **Three things deliberately absent.**
 *
 * 1. **No minimum cohort.** `rsvp.insights_min_cohort` exists because those
 *    figures are about *people* and a small one identifies somebody. These are
 *    about the *restaurant*, answered by guests it booked and served, and the
 *    dashboard shows each response beside its booking — a k-threshold over the
 *    averages would suppress nothing that is not already on the next screen.
 * 2. **No score is a judgement about the guest.** Sentiment labels what
 *    somebody wrote about a meal. Nothing here opens a case, restricts an
 *    account or feeds a badge, and `trust`'s thresholds are the right shape for
 *    a rule that does.
 * 3. **No zeros standing in for "nobody said".** Every average and the NPS
 *    score are `null` with no responses (P85b's rule) — a restaurant shown
 *    `0.0 / 5` because nobody has answered yet is being told something untrue.
 */

import { z } from 'zod';

import { IdSchema, IsoDateTimeSchema } from './primitives.js';

/*
 * ---------------------------------------------------------------------------
 * The template: aspects, NPS, and the question library
 * ---------------------------------------------------------------------------
 */

/** §16's four, in the order a guest is asked them. */
export const SURVEY_ASPECTS = ['food', 'drinks', 'service', 'staff'] as const;
export const SurveyAspectSchema = z.enum(SURVEY_ASPECTS);
export type SurveyAspect = z.infer<typeof SurveyAspectSchema>;

/** The 1–5 scale every aspect is rated on — the same scale `REV-1` uses. */
export const SURVEY_RATING_MIN = 1;
export const SURVEY_RATING_MAX = 5;

/** 0–10, the Net Promoter question's own scale. */
export const NPS_MIN = 0;
export const NPS_MAX = 10;

/**
 * What a custom question may be.
 *
 * Three kinds and no more: a 1–5 rating (so it aggregates with the aspects), a
 * choice from a closed list (so it aggregates at all), and free text (which
 * aggregates into nothing and is shown as itself). A fourth kind would be a
 * fourth thing the dashboard has to know how to draw.
 */
export const SURVEY_QUESTION_KINDS = ['rating', 'choice', 'text'] as const;
export const SurveyQuestionKindSchema = z.enum(SURVEY_QUESTION_KINDS);
export type SurveyQuestionKind = z.infer<typeof SurveyQuestionKindSchema>;

export const MAX_SURVEY_QUESTIONS = 5;
export const MAX_SURVEY_CHOICES = 6;
export const MAX_SURVEY_COMMENT_LENGTH = 2_000;

/**
 * One question from the library.
 *
 * `id` is a slug the administrator chooses and the answers are stored under, so
 * renaming a question's wording keeps its history while replacing its id starts
 * a new one — which is the honest behaviour, because a question whose words
 * changed is a different question.
 */
export const SurveyQuestionSchema = z
  .object({
    id: z
      .string()
      .trim()
      .regex(/^[a-z][a-z0-9_]{1,39}$/u, 'Expected a lower-case slug'),
    prompt: z.string().trim().min(1).max(200),
    kind: SurveyQuestionKindSchema,
    choices: z.array(z.string().trim().min(1).max(60)).max(MAX_SURVEY_CHOICES).optional(),
    required: z.boolean(),
  })
  .strict()
  .refine(
    (question) =>
      question.kind === 'choice'
        ? question.choices !== undefined &&
          question.choices.length >= 2 &&
          new Set(question.choices).size === question.choices.length
        : question.choices === undefined,
    'A choice question needs two or more distinct choices; no other kind takes any',
  );
export type SurveyQuestion = z.infer<typeof SurveyQuestionSchema>;

/**
 * The survey as it is asked.
 *
 * Stored on the row when a survey is sent as well as being a config value: an
 * administrator editing the template must not change what an already-sent
 * survey asked, or a dashboard would tally answers under questions nobody was
 * shown (P67's rule about storing the rule on the row).
 */
export const GuestSurveyTemplateSchema = z
  .object({
    aspects: z.array(SurveyAspectSchema).max(SURVEY_ASPECTS.length),
    askNps: z.boolean(),
    questions: z.array(SurveyQuestionSchema).max(MAX_SURVEY_QUESTIONS),
  })
  .strict()
  .refine(
    (template) => new Set(template.aspects).size === template.aspects.length,
    'An aspect may appear once',
  )
  .refine(
    (template) => new Set(template.questions.map((q) => q.id)).size === template.questions.length,
    'A question id may appear once',
  );
export type GuestSurveyTemplate = z.infer<typeof GuestSurveyTemplateSchema>;

/**
 * The shipped template: §16's four aspects and the NPS question, and **no
 * custom questions**.
 *
 * The four and the NPS are the row's own words, so they are a default rather
 * than an invention. A custom question is not — no document names one — so the
 * library ships empty and the first one is somebody's decision (ADR-094 §5's
 * argument for a missing lever over one that does nothing).
 */
export const DEFAULT_GUEST_SURVEY_TEMPLATE: GuestSurveyTemplate = {
  aspects: [...SURVEY_ASPECTS],
  askNps: true,
  questions: [],
};

/*
 * ---------------------------------------------------------------------------
 * The survey's own state
 * ---------------------------------------------------------------------------
 */

export const GUEST_SURVEY_STATUSES = ['sent', 'answered', 'expired'] as const;
export const GuestSurveyStatusSchema = z.enum(GUEST_SURVEY_STATUSES);
export type GuestSurveyStatus = z.infer<typeof GuestSurveyStatusSchema>;

const SURVEY_TRANSITIONS: Readonly<Record<GuestSurveyStatus, readonly GuestSurveyStatus[]>> = {
  sent: ['answered', 'expired'],
  answered: [],
  expired: [],
};

/** An answered survey never expires, which is what makes the row's two CHECKs an equivalence. */
export function canTransitionGuestSurvey(from: GuestSurveyStatus, to: GuestSurveyStatus): boolean {
  return SURVEY_TRANSITIONS[from].includes(to);
}

/*
 * ---------------------------------------------------------------------------
 * What a guest may send back
 * ---------------------------------------------------------------------------
 */

export const SurveyRatingSchema = z.int().min(SURVEY_RATING_MIN).max(SURVEY_RATING_MAX);

export const SurveyQuestionAnswerSchema = z
  .object({
    questionId: z.string().trim().min(1).max(40),
    /** A rating is sent as a number; a choice and free text as a string. */
    value: z.union([SurveyRatingSchema, z.string().trim().min(1).max(MAX_SURVEY_COMMENT_LENGTH)]),
  })
  .strict();
export type SurveyQuestionAnswer = z.infer<typeof SurveyQuestionAnswerSchema>;

export const GuestSurveyAnswerSchema = z
  .object({
    /*
     * `partialRecord`, not `record`: a guest may leave an aspect blank, and a
     * survey whose template asks about three of the four never carries a
     * fourth key at all.
     */
    ratings: z.partialRecord(SurveyAspectSchema, SurveyRatingSchema),
    nps: z.int().min(NPS_MIN).max(NPS_MAX).nullable(),
    answers: z.array(SurveyQuestionAnswerSchema).max(MAX_SURVEY_QUESTIONS),
    comment: z.string().trim().max(MAX_SURVEY_COMMENT_LENGTH).nullable(),
  })
  .strict();
export type GuestSurveyAnswer = z.infer<typeof GuestSurveyAnswerSchema>;

/**
 * A field the answer got wrong, in the shape the web renders beside the control
 * that produced it (P52's rule: a structured 400 keeps its row).
 */
export interface SurveyFieldError {
  readonly field: string;
  readonly code: 'unknown' | 'required' | 'out_of_range' | 'not_a_choice' | 'wrong_kind';
  readonly message: string;
}

/**
 * Check an answer against the template **it was asked with**.
 *
 * The wire schema already bounds every value; what this adds is the part that
 * depends on the template — an aspect the survey did not ask, an NPS answer to
 * a survey that did not ask for one, a required question left out, a choice
 * that is not one of the choices. A rule the answer does not take is refused
 * with its field rather than quietly dropped (P45's rule).
 */
export function validateSurveyAnswer(
  template: GuestSurveyTemplate,
  answer: GuestSurveyAnswer,
): readonly SurveyFieldError[] {
  const errors: SurveyFieldError[] = [];

  for (const aspect of Object.keys(answer.ratings) as SurveyAspect[]) {
    if (!template.aspects.includes(aspect)) {
      errors.push({
        field: `ratings.${aspect}`,
        code: 'unknown',
        message: `This survey did not ask about ${aspect}.`,
      });
    }
  }

  if (answer.nps !== null && !template.askNps) {
    errors.push({
      field: 'nps',
      code: 'unknown',
      message: 'This survey did not ask how likely you are to recommend us.',
    });
  }

  const byId = new Map(template.questions.map((question) => [question.id, question]));
  const seen = new Set<string>();
  for (const given of answer.answers) {
    const question = byId.get(given.questionId);
    if (question === undefined) {
      errors.push({
        field: `answers.${given.questionId}`,
        code: 'unknown',
        message: 'This survey did not ask that question.',
      });
      continue;
    }
    seen.add(question.id);
    const field = `answers.${question.id}`;
    if (question.kind === 'rating') {
      if (typeof given.value !== 'number') {
        errors.push({ field, code: 'wrong_kind', message: 'Expected a rating from 1 to 5.' });
      }
      continue;
    }
    if (typeof given.value !== 'string') {
      errors.push({ field, code: 'wrong_kind', message: 'Expected an answer in words.' });
      continue;
    }
    if (question.kind === 'choice' && !(question.choices ?? []).includes(given.value)) {
      errors.push({ field, code: 'not_a_choice', message: 'Please choose one of the options.' });
    }
  }

  for (const question of template.questions) {
    if (question.required && !seen.has(question.id)) {
      errors.push({
        field: `answers.${question.id}`,
        code: 'required',
        message: 'Please answer this question.',
      });
    }
  }

  return errors;
}

/*
 * ---------------------------------------------------------------------------
 * The figures
 * ---------------------------------------------------------------------------
 */

export const SENTIMENTS = ['positive', 'neutral', 'negative'] as const;
export const SentimentSchema = z.enum(SENTIMENTS);
export type Sentiment = z.infer<typeof SentimentSchema>;

export const NPS_BUCKETS = ['promoter', 'passive', 'detractor'] as const;
export type NpsBucket = (typeof NPS_BUCKETS)[number];

/** The standard split, and the only place it is written. */
export function npsBucketOf(score: number): NpsBucket {
  if (score >= 9) return 'promoter';
  return score >= 7 ? 'passive' : 'detractor';
}

/** One answered survey, as the arithmetic sees it. */
export interface SurveyResponseFacts {
  readonly ratings: Partial<Record<SurveyAspect, number>>;
  readonly nps: number | null;
  readonly answers: readonly SurveyQuestionAnswer[];
  readonly sentiment: Sentiment | null;
  readonly hasComment: boolean;
}

export interface SurveyAspectStat {
  readonly aspect: SurveyAspect;
  readonly responses: number;
  /** `null` until somebody has rated it — never `0`. */
  readonly average: number | null;
  /** How many gave each of the five ratings, index 0 = one star. */
  readonly distribution: readonly number[];
}

export interface SurveyNpsStat {
  readonly responses: number;
  readonly promoters: number;
  readonly passives: number;
  readonly detractors: number;
  /** −100…100, or `null` with no answers. */
  readonly score: number | null;
}

export interface SurveySentimentStat {
  readonly positive: number;
  readonly neutral: number;
  readonly negative: number;
  /** Comments nothing has labelled — because the model is off, unregistered or unwell. */
  readonly unscored: number;
}

export interface SurveyQuestionStat {
  readonly questionId: string;
  readonly prompt: string;
  readonly kind: SurveyQuestionKind;
  readonly responses: number;
  readonly average: number | null;
  readonly choices: readonly { readonly choice: string; readonly count: number }[];
}

export interface GuestSurveyFigures {
  readonly responses: number;
  readonly aspects: readonly SurveyAspectStat[];
  readonly nps: SurveyNpsStat;
  readonly sentiment: SurveySentimentStat;
  readonly questions: readonly SurveyQuestionStat[];
}

/** Two decimal places, so a dashboard never has to decide how to round. */
function meanOf(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const total = values.reduce((sum, value) => sum + value, 0);
  return Math.round((total / values.length) * 100) / 100;
}

/**
 * Every figure the dashboard shows, recomputed from the rows (P64's rule —
 * derived figures are recomputed, never incremented, so a redelivered job and a
 * deleted response are both harmless).
 *
 * The `template` decides which columns exist, so a question retired from the
 * library stops being tallied while the answers stay on their rows.
 */
export function summariseSurveys(
  template: GuestSurveyTemplate,
  responses: readonly SurveyResponseFacts[],
): GuestSurveyFigures {
  const aspects = template.aspects.map((aspect) => {
    const given = responses
      .map((response) => response.ratings[aspect])
      .filter((value): value is number => typeof value === 'number');
    const distribution = [0, 0, 0, 0, 0];
    for (const value of given) {
      const index = value - SURVEY_RATING_MIN;
      const current = distribution[index];
      if (current !== undefined) distribution[index] = current + 1;
    }
    return { aspect, responses: given.length, average: meanOf(given), distribution };
  });

  const scores = responses
    .map((response) => response.nps)
    .filter((value): value is number => typeof value === 'number');
  let promoters = 0;
  let passives = 0;
  let detractors = 0;
  for (const score of scores) {
    const bucket = npsBucketOf(score);
    if (bucket === 'promoter') promoters += 1;
    else if (bucket === 'passive') passives += 1;
    else detractors += 1;
  }
  const nps: SurveyNpsStat = {
    responses: scores.length,
    promoters,
    passives,
    detractors,
    score:
      scores.length === 0 ? null : Math.round(((promoters - detractors) / scores.length) * 100),
  };

  /*
   * Only a response that *left* a comment is counted: a guest who rated four
   * stars and wrote nothing is not neutral, they are silent, and folding them
   * into a distribution would make every venue look neutral.
   */
  const counted = { positive: 0, neutral: 0, negative: 0, unscored: 0 };
  for (const response of responses) {
    if (!response.hasComment) continue;
    if (response.sentiment === null) counted.unscored += 1;
    else counted[response.sentiment] += 1;
  }

  const questions = template.questions.map((question) => {
    const given = responses.flatMap((response) =>
      response.answers.filter((answer) => answer.questionId === question.id),
    );
    const numbers = given
      .map((answer) => answer.value)
      .filter((value): value is number => typeof value === 'number');
    const choices =
      question.kind === 'choice'
        ? (question.choices ?? []).map((choice) => ({
            choice,
            count: given.filter((answer) => answer.value === choice).length,
          }))
        : [];
    return {
      questionId: question.id,
      prompt: question.prompt,
      kind: question.kind,
      responses: given.length,
      average: question.kind === 'rating' ? meanOf(numbers) : null,
      choices,
    };
  });

  return { responses: responses.length, aspects, nps, sentiment: counted, questions };
}

/*
 * ---------------------------------------------------------------------------
 * What a model is allowed to have said
 * ---------------------------------------------------------------------------
 */

const SentimentAnswerSchema = z
  .object({
    sentiment: SentimentSchema,
    score: z.number().min(0).max(1),
  })
  .loose();

export interface SurveySentimentReading {
  readonly sentiment: Sentiment;
  readonly score: number;
}

/**
 * `{"sentiment":"positive","score":0.92}` or nothing — `parseAiWaitEstimate`'s
 * rule applied to a label instead of a number.
 *
 * Prose, a label outside the three, a score outside 0…1: `null`, and the
 * comment simply stays unlabelled. Nothing downstream may tell "the model is
 * off" from "the model answered badly", because both mean the same thing to a
 * dashboard that has to draw a column either way.
 */
export function parseSurveySentiment(text: string): SurveySentimentReading | null {
  const json = firstJsonObject(text);
  if (json === null) return null;
  const parsed = SentimentAnswerSchema.safeParse(json);
  if (!parsed.success) return null;
  return {
    sentiment: parsed.data.sentiment,
    score: Math.round(parsed.data.score * 1000) / 1000,
  };
}

export const MAX_SURVEY_SUMMARY_LENGTH = 1_200;

/**
 * Accept a written summary, or refuse it.
 *
 * A summary is prose a manager reads as if a colleague had written it, so the
 * one thing it must never do is **quote a guest who did not say that**.
 * P85b's rule for a detector's evidence, applied to a paragraph: every
 * double-quoted span has to appear verbatim in one of the comments the model
 * was shown, compared with whitespace and case normalised because a model
 * re-types a quotation rather than copying bytes. One invented quotation
 * refuses the whole summary — dropping the quotation and keeping the rest
 * would leave a sentence asserting something with its evidence removed.
 *
 * Length is bounded here rather than in the prompt, because a prompt is
 * advice and this is a rule.
 */
export function acceptSurveySummary(text: string, comments: readonly string[]): string | null {
  const summary = text.trim();
  if (summary.length === 0 || summary.length > MAX_SURVEY_SUMMARY_LENGTH) return null;
  const haystack = comments.map(normaliseQuote);
  for (const quoted of quotedSpans(summary)) {
    const needle = normaliseQuote(quoted);
    if (needle.length === 0) continue;
    if (!haystack.some((comment) => comment.includes(needle))) return null;
  }
  return summary;
}

/** Straight and curly double quotes; single quotes are apostrophes far too often. */
function quotedSpans(text: string): readonly string[] {
  return [...text.matchAll(/"([^"]*)"|“([^”]*)”/gu)].map((match) => match[1] ?? match[2] ?? '');
}

function normaliseQuote(value: string): string {
  return value
    .toLowerCase()
    .replace(/[‘’]/gu, "'")
    .replace(/[“”]/gu, '"')
    .replace(/\s+/gu, ' ')
    .trim();
}

/** The first `{…}` in a model's answer, parsed, or `null`. */
function firstJsonObject(text: string): unknown {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(text.slice(start, end + 1)) as unknown;
  } catch {
    return null;
  }
}

/*
 * ---------------------------------------------------------------------------
 * Wire shapes
 * ---------------------------------------------------------------------------
 */

/**
 * The survey a guest's page reads, by the link it was texted.
 *
 * It carries the venue's name, the visit it is about and the questions as they
 * were asked — and **never the token**, which the reader already holds, nor the
 * guest's name, number or account id, which the reader already knows and a
 * forwarded link must not disclose.
 */
export const GuestSurveyViewSchema = z
  .object({
    businessName: z.string(),
    visitedAt: IsoDateTimeSchema,
    partySize: z.int().min(1),
    status: GuestSurveyStatusSchema,
    expiresAt: IsoDateTimeSchema,
    template: GuestSurveyTemplateSchema,
    answeredAt: IsoDateTimeSchema.nullable(),
  })
  .strict();
export type GuestSurveyView = z.infer<typeof GuestSurveyViewSchema>;

/** One response, as the business's dashboard lists it. */
export const BusinessSurveyResponseSchema = z
  .object({
    id: IdSchema,
    reservationId: IdSchema,
    reservationCode: z.string(),
    guestName: z.string().nullable(),
    visitedAt: IsoDateTimeSchema,
    partySize: z.int().min(1),
    status: GuestSurveyStatusSchema,
    sentAt: IsoDateTimeSchema,
    answeredAt: IsoDateTimeSchema.nullable(),
    /*
     * `partialRecord`, not `record`: a guest may leave an aspect blank, and a
     * survey whose template asks about three of the four never carries a
     * fourth key at all.
     */
    ratings: z.partialRecord(SurveyAspectSchema, SurveyRatingSchema),
    nps: z.int().min(NPS_MIN).max(NPS_MAX).nullable(),
    answers: z.array(SurveyQuestionAnswerSchema),
    comment: z.string().nullable(),
    sentiment: SentimentSchema.nullable(),
  })
  .strict();
export type BusinessSurveyResponse = z.infer<typeof BusinessSurveyResponseSchema>;

const SurveyAspectStatSchema = z
  .object({
    aspect: SurveyAspectSchema,
    responses: z.int().min(0),
    average: z.number().nullable(),
    distribution: z.array(z.int().min(0)).length(5),
  })
  .strict();

const SurveyQuestionStatSchema = z
  .object({
    questionId: z.string(),
    prompt: z.string(),
    kind: SurveyQuestionKindSchema,
    responses: z.int().min(0),
    average: z.number().nullable(),
    choices: z.array(z.object({ choice: z.string(), count: z.int().min(0) }).strict()),
  })
  .strict();

/**
 * The dashboard's own read: the figures, and the prose if a model wrote any.
 *
 * `summary` is `null` far more often than not — the model ships unregistered —
 * and `summaryComputedAt` is what lets a screen say *when* rather than implying
 * the paragraph is about this morning.
 */
export const BusinessSurveyDashboardSchema = z
  .object({
    windowDays: z.int().min(1),
    sent: z.int().min(0),
    figures: z
      .object({
        responses: z.int().min(0),
        aspects: z.array(SurveyAspectStatSchema),
        nps: z
          .object({
            responses: z.int().min(0),
            promoters: z.int().min(0),
            passives: z.int().min(0),
            detractors: z.int().min(0),
            score: z.number().nullable(),
          })
          .strict(),
        sentiment: z
          .object({
            positive: z.int().min(0),
            neutral: z.int().min(0),
            negative: z.int().min(0),
            unscored: z.int().min(0),
          })
          .strict(),
        questions: z.array(SurveyQuestionStatSchema),
      })
      .strict(),
    summary: z.string().nullable(),
    summaryComputedAt: IsoDateTimeSchema.nullable(),
    template: GuestSurveyTemplateSchema,
  })
  .strict();
export type BusinessSurveyDashboard = z.infer<typeof BusinessSurveyDashboardSchema>;

/*
 * ---------------------------------------------------------------------------
 * Multi-location figures — P101b · `ADS-3` (§27 row 1 "multi-location
 * analytics & surveys"; ADR-142 §4)
 * ---------------------------------------------------------------------------
 */

/**
 * The template an organization's all-locations figures are counted under:
 * every aspect any location's market asks, in the catalogue's order, the NPS
 * if any asks it, and **no custom questions** — those are per market (a
 * region-scoped `survey.template`) and two markets' "question 1" need not be
 * one question. Each location's own figures keep its own questions.
 */
export function organizationSurveyTemplate(
  templates: readonly GuestSurveyTemplate[],
): GuestSurveyTemplate {
  const asked = new Set(templates.flatMap((template) => template.aspects));
  return {
    aspects: SURVEY_ASPECTS.filter((aspect) => asked.has(aspect)),
    askNps: templates.some((template) => template.askNps),
    questions: [],
  };
}

const SurveyFiguresWireSchema = BusinessSurveyDashboardSchema.shape.figures;

export const OrganizationSurveyLocationSchema = z
  .object({
    businessId: IdSchema,
    businessName: z.string().nullable(),
    storeCode: z.string().nullable(),
    /** `false` where surveys are switched off for the location's market; no figures then. */
    available: z.boolean(),
    sent: z.int().min(0),
    figures: SurveyFiguresWireSchema.nullable(),
  })
  .strict();
export type OrganizationSurveyLocation = z.infer<typeof OrganizationSurveyLocationSchema>;

/** `GET /organizations/:organizationId/surveys/summary`. */
export const OrganizationSurveyDashboardSchema = z
  .object({
    windowDays: z.int().min(1),
    /** Sent at the available locations inside the window. */
    sent: z.int().min(0),
    /** Every available location's answers, counted under {@link organizationSurveyTemplate}. */
    figures: SurveyFiguresWireSchema,
    template: GuestSurveyTemplateSchema,
    /** Each active location, oldest first. */
    locations: z.array(OrganizationSurveyLocationSchema),
  })
  .strict();
export type OrganizationSurveyDashboard = z.infer<typeof OrganizationSurveyDashboardSchema>;

/**
 * The figures in the shape the wire schema parses.
 *
 * `summariseSurveys` answers `readonly` arrays, because nothing downstream may
 * edit a computed figure; zod infers mutable ones. One shallow copy here rather
 * than a cast at each call site, so the two shapes cannot drift apart silently.
 */
export function surveyFiguresToWire(
  figures: GuestSurveyFigures,
): BusinessSurveyDashboard['figures'] {
  return {
    responses: figures.responses,
    aspects: figures.aspects.map((aspect) => ({
      ...aspect,
      distribution: [...aspect.distribution],
    })),
    nps: { ...figures.nps },
    sentiment: { ...figures.sentiment },
    questions: figures.questions.map((question) => ({
      ...question,
      choices: question.choices.map((choice) => ({ ...choice })),
    })),
  };
}

/** What §40 explains about the survey, beside the booking and waitlist rules. */
export interface SurveyRulesView {
  readonly template: GuestSurveyTemplate;
  readonly delayMinutes: number;
  readonly expiryHours: number;
  readonly sentimentPromptKey: string;
  readonly summaryPromptKey: string;
  readonly aiTimeoutMs: number;
  readonly summaryWindowDays: number;
  readonly summaryMinResponses: number;
  readonly summaryMinIntervalMinutes: number;
  readonly flagKey: 'guest_survey';
}
