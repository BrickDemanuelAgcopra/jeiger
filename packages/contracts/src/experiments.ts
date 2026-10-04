/**
 * Experiments — A/B tests and cohorts on top of the flags (`FLAG-1`, feature
 * map §37 row 3: "A/B tests & cohorts (Bee pilot, Suggest a Date, Liked You
 * layouts) — Experiment manager"). TASK-105a; ADR-160.
 *
 * **A surface is code; an experiment is data.** The same arrangement as
 * `FLAG_KEYS`: an experiment only means something where code reads its
 * variant, so the *places* that read one — and the variant keys each place
 * understands — are catalogued here and ship with that code. An administrator
 * creates, starts, pauses and concludes experiments **on** a surface at
 * `/admin/experiments`; one that names an uncatalogued surface or a variant the
 * surface's code does not know is refused, because it would be an experiment
 * that splits people into groups which all see the same thing.
 *
 * Each surface names **the flag that admits its population**. An experiment
 * never widens a flag: a person the flag keeps out is in no arm at all (they
 * see the status quo and are not counted). That is the "cohort gating" half of
 * the requirement — the Bee pilot's invite list and countries are `bee_pilot`'s
 * `beta` cohort and `countries` targeting (ADR-015), and the experiment runs
 * inside them.
 *
 * **What the variants mean is not written anywhere** (PRD §12 q1076). The
 * defaults: the **first** variant of each surface is the status quo and the
 * control, and the others are the smallest change the surface's feature map
 * row admits — Bee's no-swipe matching against the People deck, Suggest a Date
 * offered or held back, Liked You as today's grid or a list. Assignment is
 * built here; what each arm renders is TASK-105b (Bee) and TASK-105c (the two
 * client arms).
 *
 * **Assignment is the flags' hash** (`sha256(userId:salt)` mod 10 000), with
 * two independent salts: `experiment:<key>:traffic` decides whether a person is
 * in the experiment at all, `experiment:<key>` which arm. So raising the
 * traffic share keeps everyone already in, in the same arm — and the arms'
 * weights are frozen once an experiment starts, which is the other half of
 * "deterministic". The evaluation needs a hash and the flag's targeting, so it
 * runs in `apps/api` only; clients receive a variant or `null`.
 */

import { z } from 'zod';
import type { DomainEventName } from './domain-events.js';
import type { FlagKey } from './flag-keys.js';
import { FlagPlatformSchema, FlagTargetingSchema, RolloutPercentSchema } from './flags.js';
import { CountryCodeSchema, IdSchema, IsoDateTimeSchema } from './primitives.js';

/*
 * ---------------------------------------------------------------------------
 * Goals
 * ---------------------------------------------------------------------------
 */

/**
 * What an experiment may count as a conversion: a domain event naming the
 * person who converted. Two, because two are what the example surfaces need —
 * a match (both people of `match.created`) and a Date Event sent (the user
 * actor of `event.sent`). A new goal is a consumer in
 * `modules/flags/experiments` that knows whose conversion the event is.
 */
export const EXPERIMENT_GOALS = [
  'match.created',
  'event.sent',
] as const satisfies readonly DomainEventName[];
export const ExperimentGoalSchema = z.enum(EXPERIMENT_GOALS);
export type ExperimentGoal = z.infer<typeof ExperimentGoalSchema>;

/*
 * ---------------------------------------------------------------------------
 * Surfaces
 * ---------------------------------------------------------------------------
 */

export interface ExperimentSurfaceDefinition {
  readonly key: string;
  readonly description: string;
  /** Where the surface comes from — checked by review, not decoration. */
  readonly source: string;
  /** The flag whose audience the experiment runs inside. */
  readonly flag: FlagKey;
  /** Variant keys the surface's code understands; the first is the control. */
  readonly variants: readonly [string, ...string[]];
  /** The goals an experiment on this surface may count. */
  readonly goals: readonly ExperimentGoal[];
}

const surface = <const TDefinition extends ExperimentSurfaceDefinition>(
  definition: TDefinition,
): TDefinition => definition;

export const EXPERIMENT_SURFACES = [
  surface({
    key: 'bee_pilot',
    description:
      'Dates powered by Bee: the invite-only pilot cohort split between the People deck (swipe) ' +
      'and Bee’s no-swipe matching (bee). The cohort is `bee_pilot`’s beta list and countries.',
    source: 'Feature map §15 (Dates powered by Bee), §37 row 3; PRD DATE-7',
    flag: 'bee_pilot',
    variants: ['swipe', 'bee'],
    goals: ['match.created'],
  }),
  surface({
    key: 'suggest_a_date',
    description:
      'Suggest a Date on a match: offered (shown) or held back (hidden) inside the ' +
      '`suggest_a_date` flag’s geo experiment.',
    source: 'Feature map §15 (Suggest a Date, “experimental”), §37 row 3',
    flag: 'suggest_a_date',
    variants: ['shown', 'hidden'],
    goals: ['event.sent'],
  }),
  surface({
    key: 'liked_you_layout',
    description: 'Liked You laid out as today’s grid or as a list.',
    source: 'Feature map §37 row 3 (“Liked You layouts”), §15 (Liked You)',
    flag: 'liked_you',
    variants: ['grid', 'list'],
    goals: ['match.created'],
  }),
] as const;

export type ExperimentSurface = (typeof EXPERIMENT_SURFACES)[number]['key'];

export const ExperimentSurfaceSchema = z.enum(
  EXPERIMENT_SURFACES.map((definition) => definition.key) as unknown as readonly [
    ExperimentSurface,
    ...ExperimentSurface[],
  ],
);

export function experimentSurfaceDefinition(
  key: string,
): (typeof EXPERIMENT_SURFACES)[number] | undefined {
  return EXPERIMENT_SURFACES.find((definition) => definition.key === key);
}

/** The surface's control: its first variant, the status quo. */
export function experimentControl(key: ExperimentSurface): string {
  // The catalogue is a closed literal, so the lookup always succeeds.
  return experimentSurfaceDefinition(key)!.variants[0];
}

/*
 * ---------------------------------------------------------------------------
 * States
 * ---------------------------------------------------------------------------
 */

/**
 * `draft` → `running` ⇄ `paused` → `concluded`.
 *
 * Only `running` assigns anybody. A paused experiment shows everyone the
 * status quo and logs nothing (q1078) — the arms are kept, so resuming puts
 * each person back in the arm they had.
 */
export const EXPERIMENT_STATES = ['draft', 'running', 'paused', 'concluded'] as const;
export const ExperimentStateSchema = z.enum(EXPERIMENT_STATES);
export type ExperimentState = z.infer<typeof ExperimentStateSchema>;

export const EXPERIMENT_ACTIONS = ['start', 'pause', 'resume', 'conclude'] as const;
export const ExperimentActionSchema = z.enum(EXPERIMENT_ACTIONS);
export type ExperimentAction = z.infer<typeof ExperimentActionSchema>;

const TRANSITIONS: Readonly<
  Record<ExperimentAction, { from: readonly ExperimentState[]; to: ExperimentState }>
> = {
  start: { from: ['draft'], to: 'running' },
  pause: { from: ['running'], to: 'paused' },
  resume: { from: ['paused'], to: 'running' },
  conclude: { from: ['running', 'paused'], to: 'concluded' },
};

/** The state an action leads to, or `undefined` when it is not allowed from `state`. */
export function experimentTransition(
  state: ExperimentState,
  action: ExperimentAction,
): ExperimentState | undefined {
  const transition = TRANSITIONS[action];
  return transition.from.includes(state) ? transition.to : undefined;
}

/** States in which the surface is taken: at most one such experiment per surface. */
export const LIVE_EXPERIMENT_STATES = [
  'running',
  'paused',
] as const satisfies readonly ExperimentState[];

/*
 * ---------------------------------------------------------------------------
 * Definition
 * ---------------------------------------------------------------------------
 */

/** An experiment's own key — a run, so `liked_you_layout_2026_10`, not the surface. */
export const ExperimentKeySchema = z.string().regex(/^[a-z][a-z0-9_]{1,62}$/u, {
  message: 'Lower-case letters, digits and underscores, starting with a letter.',
});

export const ExperimentVariantSchema = z
  .object({
    key: z.string().min(1).max(40),
    /** Share of the experiment's population, in basis points; shares sum to 10 000. */
    weightBps: z.int().min(0).max(10_000),
  })
  .strict();
export type ExperimentVariant = z.infer<typeof ExperimentVariantSchema>;

export const ExperimentVariantsSchema = z
  .array(ExperimentVariantSchema)
  .min(2)
  .max(5)
  .refine((variants) => new Set(variants.map((variant) => variant.key)).size === variants.length, {
    message: 'Each variant has its own key.',
  })
  .refine((variants) => variants.reduce((sum, variant) => sum + variant.weightBps, 0) === 10_000, {
    message: 'The variants’ shares must add up to 100% (10 000 bps).',
  });

/**
 * Who, *inside the surface flag's audience*, the experiment may include —
 * the flags' own targeting vocabulary, so "US only" or an invite list means
 * the same thing here as on a flag. `cohort` is a filter here (unlike a flag,
 * where it is the `beta` state's audience): an experiment has no `beta` state,
 * and an administrator who lists people means only those people.
 */
export const ExperimentAudienceSchema = FlagTargetingSchema;
export type ExperimentAudience = z.infer<typeof ExperimentAudienceSchema>;

interface SurfaceIssue {
  readonly path: (string | number)[];
  readonly message: string;
}

/** What is wrong with an experiment's variants and goal for its surface; empty when nothing. */
function surfaceIssues(value: {
  surface: string;
  variants: readonly ExperimentVariant[];
  goal: ExperimentGoal | null;
}): SurfaceIssue[] {
  const definition = experimentSurfaceDefinition(value.surface);
  if (definition === undefined) return [];
  const known: readonly string[] = definition.variants;
  const issues: SurfaceIssue[] = [];

  for (const [index, variant] of value.variants.entries()) {
    if (!known.includes(variant.key)) {
      issues.push({
        path: ['variants', index, 'key'],
        message: `“${definition.key}” has no variant “${variant.key}” (it knows ${known.join(', ')}).`,
      });
    }
  }
  if (!value.variants.some((variant) => variant.key === definition.variants[0])) {
    issues.push({
      path: ['variants'],
      message: `An experiment compares against the status quo, so it needs “${definition.variants[0]}”.`,
    });
  }
  if (value.goal !== null && !(definition.goals as readonly string[]).includes(value.goal)) {
    issues.push({
      path: ['goal'],
      message: `“${definition.key}” can count ${definition.goals.join(', ')} only.`,
    });
  }
  return issues;
}

/** `POST /admin/experiments` — a new draft. */
export const ExperimentInputSchema = z
  .object({
    key: ExperimentKeySchema,
    surface: ExperimentSurfaceSchema,
    name: z.string().trim().min(1).max(200),
    description: z.string().trim().max(2_000).nullable().default(null),
    variants: ExperimentVariantsSchema,
    audience: ExperimentAudienceSchema.default({}),
    trafficPct: RolloutPercentSchema,
    /** `null` counts exposures only. */
    goal: ExperimentGoalSchema.nullable(),
  })
  .strict()
  .superRefine((value, context) => {
    for (const issue of surfaceIssues(value)) {
      context.addIssue({ code: 'custom', path: issue.path, message: issue.message });
    }
  });
export type ExperimentInput = z.infer<typeof ExperimentInputSchema>;

/**
 * `PUT /admin/experiments/:key` — replace the editable fields.
 *
 * `variants` and `goal` are a draft's only: changing an arm's share after
 * anybody was assigned would move people between arms, and changing what is
 * counted would mix two experiments' numbers. `audience` and `trafficPct`
 * stay editable until it concludes — they decide who is *in*, not which arm.
 */
export const ExperimentUpdateSchema = z
  .object({
    name: z.string().trim().min(1).max(200),
    description: z.string().trim().max(2_000).nullable(),
    variants: ExperimentVariantsSchema,
    audience: ExperimentAudienceSchema,
    trafficPct: RolloutPercentSchema,
    goal: ExperimentGoalSchema.nullable(),
  })
  .strict();
export type ExperimentUpdate = z.infer<typeof ExperimentUpdateSchema>;

/** `ExperimentUpdateSchema` checked against a surface — the service's half of the check. */
export function experimentUpdateIssues(
  surfaceKey: ExperimentSurface,
  update: ExperimentUpdate,
): string[] {
  return surfaceIssues({ surface: surfaceKey, ...update }).map((issue) => issue.message);
}

/** `POST /admin/experiments/:key/status`. `winner` only with `conclude`. */
export const ExperimentTransitionInputSchema = z
  .object({
    action: ExperimentActionSchema,
    winner: z.string().min(1).max(40).optional(),
  })
  .strict()
  .refine((value) => value.winner === undefined || value.action === 'conclude', {
    message: 'A winner is named when an experiment concludes.',
    path: ['winner'],
  });
export type ExperimentTransitionInput = z.infer<typeof ExperimentTransitionInputSchema>;

/** One experiment as `/admin/experiments` reads it. */
export const ExperimentSchema = z
  .object({
    key: ExperimentKeySchema,
    surface: ExperimentSurfaceSchema,
    flag: z.string(),
    name: z.string(),
    description: z.string().nullable(),
    state: ExperimentStateSchema,
    variants: z.array(ExperimentVariantSchema),
    control: z.string(),
    audience: ExperimentAudienceSchema,
    trafficPct: RolloutPercentSchema,
    goal: ExperimentGoalSchema.nullable(),
    winner: z.string().nullable(),
    startedAt: IsoDateTimeSchema.nullable(),
    endedAt: IsoDateTimeSchema.nullable(),
    createdAt: IsoDateTimeSchema,
    updatedAt: IsoDateTimeSchema,
  })
  .strict();
export type Experiment = z.infer<typeof ExperimentSchema>;

export const ExperimentListSchema = z.object({ items: z.array(ExperimentSchema) }).strict();
export type ExperimentList = z.infer<typeof ExperimentListSchema>;

/*
 * ---------------------------------------------------------------------------
 * Results
 * ---------------------------------------------------------------------------
 */

/**
 * `GET /admin/experiments/:key/results` — the read model: per arm, how many
 * people were exposed and how many of them converted *after* their first
 * exposure. `conversionRate` is `null` before anybody is exposed (an arm
 * nobody saw has no rate, not a rate of zero). No significance test — none
 * is named anywhere (q1077); the counts are what one would be computed from.
 */
export const ExperimentResultsSchema = z
  .object({
    key: ExperimentKeySchema,
    surface: ExperimentSurfaceSchema,
    state: ExperimentStateSchema,
    goal: ExperimentGoalSchema.nullable(),
    control: z.string(),
    startedAt: IsoDateTimeSchema.nullable(),
    endedAt: IsoDateTimeSchema.nullable(),
    variants: z.array(
      z
        .object({
          variant: z.string(),
          weightBps: z.int().min(0).max(10_000),
          exposed: z.int().nonnegative(),
          converted: z.int().nonnegative(),
          conversionRate: z.number().min(0).max(1).nullable(),
        })
        .strict(),
    ),
  })
  .strict();
export type ExperimentResults = z.infer<typeof ExperimentResultsSchema>;

/*
 * ---------------------------------------------------------------------------
 * Assignment
 * ---------------------------------------------------------------------------
 */

/**
 * Why a person is in no arm — the gates in the order they are asked.
 * `GET /admin/experiments/:key/assignment` says which one; a consumer is
 * never told (it learns *that* it is in an arm, never why not — ADR-015 §7).
 */
export const EXPERIMENT_EXCLUSIONS = [
  'not_running',
  'anonymous',
  'flag',
  'audience',
  'cohort',
  'traffic',
] as const;
export const ExperimentExclusionSchema = z.enum(EXPERIMENT_EXCLUSIONS);
export type ExperimentExclusion = z.infer<typeof ExperimentExclusionSchema>;

/**
 * Which arm a hash bucket falls in: the shares laid end to end in the order
 * the experiment lists them. A variant weighted 0 is never assigned. Shares
 * always sum to 10 000, so the fall-through is unreachable; it answers the
 * first variant rather than throwing.
 */
export function assignExperimentVariant(
  bucket: number,
  variants: readonly Pick<ExperimentVariant, 'key' | 'weightBps'>[],
): string {
  let ceiling = 0;
  for (const variant of variants) {
    ceiling += variant.weightBps;
    if (bucket < ceiling) return variant.key;
  }
  return variants[0]?.key ?? '';
}

/**
 * `GET /experiments/assignments` — every surface, the caller's arm or `null`.
 * `null` means "show the status quo": no experiment is running there, or the
 * caller is not in it. Never a reason.
 */
export const ExperimentAssignmentsSchema = z
  .object({ assignments: z.record(ExperimentSurfaceSchema, z.string().nullable()) })
  .strict();
export type ExperimentAssignments = z.infer<typeof ExperimentAssignmentsSchema>;

/** `POST /experiments/:surface/exposures` — the arm the server recorded, or `null`. */
export const ExperimentExposureSchema = z
  .object({ surface: ExperimentSurfaceSchema, variant: z.string().nullable() })
  .strict();
export type ExperimentExposure = z.infer<typeof ExperimentExposureSchema>;

/** The client hints both consumer routes accept — what `/flags/evaluate` accepts. */
export const ExperimentHintsSchema = z
  .object({
    platform: FlagPlatformSchema.optional(),
    device: z.string().trim().min(1).max(128).optional(),
  })
  .strict();
export type ExperimentHints = z.infer<typeof ExperimentHintsSchema>;

/**
 * `GET /admin/experiments/:key/assignment` — a QA lookup: would this person
 * be in, and in which arm? The administrator supplies the place and platform
 * a request would carry (the server cannot know where somebody *will* be).
 */
export const ExperimentAssignmentQuerySchema = z
  .object({
    userId: IdSchema,
    country: CountryCodeSchema.optional(),
    city: z.string().trim().min(1).max(128).optional(),
    platform: FlagPlatformSchema.optional(),
  })
  .strict();
export type ExperimentAssignmentQuery = z.infer<typeof ExperimentAssignmentQuerySchema>;

export const ExperimentAssignmentExplanationSchema = z
  .object({
    key: ExperimentKeySchema,
    userId: IdSchema,
    variant: z.string().nullable(),
    excludedBy: ExperimentExclusionSchema.nullable(),
    /** The person's exposure row, when they have been shown an arm. */
    exposure: z
      .object({
        variant: z.string(),
        firstExposedAt: IsoDateTimeSchema,
        lastExposedAt: IsoDateTimeSchema,
        convertedAt: IsoDateTimeSchema.nullable(),
      })
      .strict()
      .nullable(),
  })
  .strict();
export type ExperimentAssignmentExplanation = z.infer<typeof ExperimentAssignmentExplanationSchema>;
