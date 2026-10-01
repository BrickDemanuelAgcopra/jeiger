/**
 * Saved segments — `NET-1`'s "member segmentation & campaigns" (P100e ·
 * TASK-100e; feature map §27 row 3, §32 "custom segments"; PRD §12 q690,
 * q930–q935; ADR-140).
 *
 * A segment is a **saved rule** over the members of one group or one Pro
 * Network: a name and a conjunction of rules from the closed vocabulary below.
 * A campaign is a broadcast addressed to it (`audience: { kind: 'segment' }`),
 * sent by P88a's sender, throttled and counted like every other broadcast.
 *
 * | Rule            | Means                                                         | Answered by |
 * |-----------------|---------------------------------------------------------------|-------------|
 * | `group`         | an active member of **any** of these groups (a network's only) | `group` |
 * | `joined_within` | first joined the group — or any of the network's groups — in the last N days | `group` |
 * | `attended`      | checked in at **an** event of the group's (the network's groups') in the last N days | `rsvp` |
 * | `rsvp_status`   | answered **this** event with one of these statuses, or is in its queue | `rsvp` |
 * | `topics`        | lists **any** of these interests, **publicly**, on their profile | `profile` |
 *
 * Every rule narrows the subject's own members; nothing here can name somebody
 * who is not one. Rules are ANDed and each kind appears once — a rule that
 * wants "either" says so inside itself (`groupIds`, `statuses`, `interests`),
 * so the whole definition reads as one sentence (q931).
 */

import { z } from 'zod';

import { IdSchema, IsoDateTimeSchema } from './primitives.js';
import { TaxonomyKeySchema } from './taxonomy.js';

/* ------------------------------------------------------------ vocabulary */

/**
 * What a segment can be saved over. An event's people already have names
 * (Going, Maybe, the queue); a segment is about a membership (q930).
 */
export const SEGMENT_SUBJECT_TYPES = ['group', 'network'] as const;
export const SegmentSubjectTypeSchema = z.enum(SEGMENT_SUBJECT_TYPES);
export type SegmentSubjectType = z.infer<typeof SegmentSubjectTypeSchema>;

export const SEGMENT_RULE_KINDS = [
  'group',
  'joined_within',
  'attended',
  'rsvp_status',
  'topics',
] as const;
export const SegmentRuleKindSchema = z.enum(SEGMENT_RULE_KINDS);
export type SegmentRuleKind = z.infer<typeof SegmentRuleKindSchema>;

/**
 * Which rules each subject answers. `group` picks some of a **network's**
 * groups; on a group it could only name the group itself.
 */
export const SEGMENT_RULES_BY_SUBJECT = {
  group: ['joined_within', 'attended', 'rsvp_status', 'topics'],
  network: ['group', 'joined_within', 'attended', 'rsvp_status', 'topics'],
} as const satisfies Readonly<Record<SegmentSubjectType, readonly SegmentRuleKind[]>>;

/** Whether `kind` is a rule `subjectType` answers. */
export function segmentRuleAllowed(
  subjectType: SegmentSubjectType,
  kind: SegmentRuleKind,
): boolean {
  return (SEGMENT_RULES_BY_SUBJECT[subjectType] as readonly string[]).includes(kind);
}

/**
 * The answers `rsvp_status` may ask for: P48's three a person gives, and the
 * live queue (`waiting` or `offered`). `removed` is an organizer's act, not an
 * answer, and is not offered.
 */
export const SEGMENT_RSVP_STATUSES = ['going', 'maybe', 'not_going', 'waitlist'] as const;
export const SegmentRsvpStatusSchema = z.enum(SEGMENT_RSVP_STATUSES);
export type SegmentRsvpStatus = z.infer<typeof SegmentRsvpStatusSchema>;

/*
 * Wire bounds, not product rules (the `BROADCAST_CUSTOM_MAX` argument): each
 * keeps one request's SQL bounded. How many segments a subject may keep is a
 * product rule and is config (`broadcast.segments_max_per_subject`).
 */
export const SEGMENT_NAME_MAX = 120;
export const SEGMENT_GROUPS_MAX = 200;
export const SEGMENT_INTERESTS_MAX = 20;
/** Ten years — a window longer than the platform has existed is "ever". */
export const SEGMENT_DAYS_MAX = 3_650;

const DaysSchema = z.int().min(1).max(SEGMENT_DAYS_MAX);

/** One rule. Each list is "any of", and a list never repeats itself. */
export const SegmentRuleSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('group'),
    groupIds: z
      .array(IdSchema)
      .min(1)
      .max(SEGMENT_GROUPS_MAX)
      .refine((ids) => new Set(ids).size === ids.length, 'A group is listed once.'),
  }),
  z.strictObject({ kind: z.literal('joined_within'), days: DaysSchema }),
  z.strictObject({ kind: z.literal('attended'), withinDays: DaysSchema }),
  z.strictObject({
    kind: z.literal('rsvp_status'),
    eventId: IdSchema,
    statuses: z
      .array(SegmentRsvpStatusSchema)
      .min(1)
      .max(SEGMENT_RSVP_STATUSES.length)
      .refine((values) => new Set(values).size === values.length, 'A status is listed once.'),
  }),
  z.strictObject({
    kind: z.literal('topics'),
    interests: z
      .array(TaxonomyKeySchema)
      .min(1)
      .max(SEGMENT_INTERESTS_MAX)
      .refine((keys) => new Set(keys).size === keys.length, 'An interest is listed once.'),
  }),
]);
export type SegmentRule = z.infer<typeof SegmentRuleSchema>;
export type SegmentRuleOf<K extends SegmentRuleKind> = Extract<SegmentRule, { kind: K }>;

/** A segment's definition: one to five rules, each kind at most once, ANDed. */
export const SegmentRulesSchema = z
  .array(SegmentRuleSchema)
  .min(1)
  .max(SEGMENT_RULE_KINDS.length)
  .refine(
    (rules) => new Set(rules.map((rule) => rule.kind)).size === rules.length,
    'Each kind of rule appears once; a rule lists its own alternatives.',
  );
export type SegmentRules = z.infer<typeof SegmentRulesSchema>;

export const SegmentNameSchema = z.string().trim().min(1).max(SEGMENT_NAME_MAX);

/** One problem with a definition, bound to its rule (`rules.2.groupIds`). */
export interface SegmentRuleProblem {
  readonly field: string;
  readonly code: string;
  readonly message: string;
}

/**
 * The rules this subject does not answer, each named by its position — the
 * part of a definition that can be judged without a database. Whether a group
 * is the network's or an event the subject's is the owning module's question.
 */
export function segmentRulesProblems(
  subjectType: SegmentSubjectType,
  rules: readonly SegmentRule[],
): SegmentRuleProblem[] {
  return rules.flatMap((rule, index) =>
    segmentRuleAllowed(subjectType, rule.kind)
      ? []
      : [
          {
            field: `rules.${String(index)}`,
            code: 'not_for_subject',
            message:
              rule.kind === 'group'
                ? 'Only a network’s segment can pick some of its groups.'
                : `A ${subjectType} segment has no "${rule.kind}" rule.`,
          },
        ],
  );
}

/* ------------------------------------------------------------- the wire */

/** `POST /broadcast-segments`. */
export const SegmentCreateSchema = z.strictObject({
  subjectType: SegmentSubjectTypeSchema,
  subjectId: IdSchema,
  name: SegmentNameSchema,
  rules: SegmentRulesSchema,
});
export type SegmentCreate = z.infer<typeof SegmentCreateSchema>;

/** `PATCH /broadcast-segments/:id` — the subject is fixed at creation. */
export const SegmentUpdateSchema = z
  .strictObject({ name: SegmentNameSchema, rules: SegmentRulesSchema })
  .partial()
  .refine((value) => value.name !== undefined || value.rules !== undefined, 'Nothing to change.');
export type SegmentUpdate = z.infer<typeof SegmentUpdateSchema>;

/** `POST /broadcast-segments/preview` — an unsaved definition, counted. */
export const SegmentPreviewRequestSchema = SegmentCreateSchema.omit({ name: true });
export type SegmentPreviewRequest = z.infer<typeof SegmentPreviewRequestSchema>;

/** How many of the subject's members a definition matches **now**. */
export const SegmentCountSchema = z.strictObject({
  count: z.int().nonnegative(),
  /** The subject's members the rules were asked about, for "N of M". */
  population: z.int().nonnegative(),
});
export type SegmentCount = z.infer<typeof SegmentCountSchema>;

export const SegmentViewSchema = z.strictObject({
  id: IdSchema,
  subjectType: SegmentSubjectTypeSchema,
  subjectId: IdSchema,
  name: z.string(),
  rules: SegmentRulesSchema,
  createdAt: IsoDateTimeSchema,
  updatedAt: IsoDateTimeSchema,
});
export type SegmentView = z.infer<typeof SegmentViewSchema>;

export const SegmentListSchema = z.strictObject({ items: z.array(SegmentViewSchema) });
export type SegmentList = z.infer<typeof SegmentListSchema>;

/**
 * `GET /admin/broadcast-segments` (P100g) — every saved segment, newest first,
 * a keyset page. The rules are the vocabulary's and name no person; the
 * console reads which subject each belongs to, never who is in it.
 */
export const AdminSegmentListSchema = z.strictObject({
  items: z.array(SegmentViewSchema),
  nextCursor: z.string().nullable(),
});
export type AdminSegmentList = z.infer<typeof AdminSegmentListSchema>;
