/**
 * Enterprise audiences and retargeting (P101g · `ADS-3`; feature map §26
 * row 4 "Audiences, retargeting", Super Admin "audience rules"; PRD §12
 * q990–q999; ADR-145).
 *
 * An audience is a **saved rule an organization writes about its own
 * customers**: a name and a conjunction of rules from the closed vocabulary
 * below. An `enterprise` campaign may name one, and its units are then served
 * only to a viewer the rules match — asked at the serve, about **that viewer
 * only**. Nothing enumerates an audience, counts it or shows who is in it, and
 * no membership is stored: each rule is answered by the module that owns its
 * fact (the P100e segment-resolver shape), from rows that exist anyway.
 *
 * | Rule                | Matches a viewer who …                                                   | Answered by  | Needs an account |
 * |---------------------|--------------------------------------------------------------------------|--------------|------------------|
 * | `retargeting`       | saw (or clicked) one of this organization's units in the last N days     | `ads`        | no               |
 * | `followers`         | follows one of its locations                                             | `social`     | yes              |
 * | `reviewers`         | published a review of one of its locations in the last N days            | `content`    | yes              |
 * | `diners`            | was seated (or checked in) at one of its locations in the last N days    | `restaurant` | yes              |
 * | `service_customers` | sent one of its locations a quote request in the last N days             | `services`   | yes              |
 *
 * Every rule but `retargeting` is about the organization's **own locations**
 * (all of them, or the ones it names), and only those that are still its
 * locations at the serve — a listing that left is nobody's evidence any more.
 * A signed-out visitor matches no rule that needs an account: there is
 * nothing personal to ask about (q991). `retargeting` remembers the salted
 * viewer key the frequency cap already uses, in Redis only, and forgets it
 * when the window closes (q992).
 *
 * Rules are ANDed and each kind appears once — "followers **or** diners" is
 * two campaigns (q993).
 */

import { z } from 'zod';

import { IdSchema, IsoDateTimeSchema } from './primitives.js';

/* ------------------------------------------------------------ vocabulary */

export const AD_AUDIENCE_RULE_KINDS = [
  'retargeting',
  'followers',
  'reviewers',
  'diners',
  'service_customers',
] as const;
export const AdAudienceRuleKindSchema = z.enum(AD_AUDIENCE_RULE_KINDS);
export type AdAudienceRuleKind = z.infer<typeof AdAudienceRuleKindSchema>;

/** The module that answers each rule, and whether it can only be about a signed-in account. */
export const AD_AUDIENCE_RULES: Readonly<
  Record<
    AdAudienceRuleKind,
    {
      readonly owner: 'ads' | 'social' | 'content' | 'restaurant' | 'services';
      readonly personal: boolean;
    }
  >
> = {
  retargeting: { owner: 'ads', personal: false },
  followers: { owner: 'social', personal: true },
  reviewers: { owner: 'content', personal: true },
  diners: { owner: 'restaurant', personal: true },
  service_customers: { owner: 'services', personal: true },
};

/** What a retargeting rule remembers: a unit served to the viewer, or one they clicked. */
export const AD_RETARGETING_EVENTS = ['seen', 'clicked'] as const;
export const AdRetargetingEventSchema = z.enum(AD_RETARGETING_EVENTS);
export type AdRetargetingEvent = z.infer<typeof AdRetargetingEventSchema>;

/*
 * Wire bounds, not product rules (the `SEGMENT_DAYS_MAX` argument): each keeps
 * one serve's question bounded. How long retargeting remembers, and how many
 * audiences an organization keeps, are config (`ads.audiences`).
 */
export const AD_AUDIENCE_NAME_MAX = 80;
export const AD_AUDIENCE_LOCATIONS_MAX = 100;
/** A year: an older visit is not evidence of anything an advertisement can use. */
export const AD_AUDIENCE_DAYS_MAX = 365;
/** Retargeting's ceiling; `ads.audiences.retargetingDays` may only lower it. */
export const AD_RETARGETING_DAYS_MAX = 30;

const DaysSchema = z.int().min(1).max(AD_AUDIENCE_DAYS_MAX);

/** Some of the organization's locations, or — empty — all of them. */
const LocationIdsSchema = z
  .array(IdSchema)
  .max(AD_AUDIENCE_LOCATIONS_MAX)
  .refine((ids) => new Set(ids).size === ids.length, 'A location is listed once.')
  .default([]);

export const AdAudienceRuleSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('retargeting'),
    event: AdRetargetingEventSchema,
    withinDays: z.int().min(1).max(AD_RETARGETING_DAYS_MAX),
  }),
  z.strictObject({ kind: z.literal('followers'), locationIds: LocationIdsSchema }),
  z.strictObject({
    kind: z.literal('reviewers'),
    withinDays: DaysSchema,
    locationIds: LocationIdsSchema,
  }),
  z.strictObject({
    kind: z.literal('diners'),
    withinDays: DaysSchema,
    locationIds: LocationIdsSchema,
  }),
  z.strictObject({
    kind: z.literal('service_customers'),
    withinDays: DaysSchema,
    locationIds: LocationIdsSchema,
  }),
]);
export type AdAudienceRule = z.infer<typeof AdAudienceRuleSchema>;
export type AdAudienceRuleOf<K extends AdAudienceRuleKind> = Extract<AdAudienceRule, { kind: K }>;

/** An audience's definition: one rule of each kind at most, ANDed. */
export const AdAudienceRulesSchema = z
  .array(AdAudienceRuleSchema)
  .min(1)
  .max(AD_AUDIENCE_RULE_KINDS.length)
  .refine(
    (rules) => new Set(rules.map((rule) => rule.kind)).size === rules.length,
    'Each kind of rule appears once.',
  );
export type AdAudienceRules = z.infer<typeof AdAudienceRulesSchema>;

/** Whether a rule can only match a signed-in account. */
export function audienceRuleIsPersonal(rule: AdAudienceRule): boolean {
  return AD_AUDIENCE_RULES[rule.kind].personal;
}

/** The locations a rule names, or `[]` (all of them, and none for `retargeting`). */
export function audienceRuleLocations(rule: AdAudienceRule): readonly string[] {
  return rule.kind === 'retargeting' ? [] : rule.locationIds;
}

/**
 * The locations a rule is about at the serve: the ones it names that are
 * still the organization's active locations, or — naming none — all of them.
 * A rule whose named locations have all left is about nothing, and matches
 * nobody.
 */
export function audienceRuleScope(
  rule: AdAudienceRule,
  activeLocations: ReadonlySet<string>,
): readonly string[] {
  const named = audienceRuleLocations(rule);
  if (named.length === 0) return [...activeLocations];
  return named.filter((id) => activeLocations.has(id));
}

/** One problem with a definition, bound to its rule (`rules.1.locationIds`). */
export interface AdAudienceRuleProblem {
  readonly field: string;
  readonly code: 'not_a_location' | 'beyond_retention' | 'unanswered';
  readonly message: string;
}

/**
 * The problems that can be judged from the organization's locations and the
 * configured retention, each bound to its rule's position.
 */
export function audienceRulesProblems(
  rules: readonly AdAudienceRule[],
  organizationLocations: ReadonlySet<string>,
  retargetingDays: number,
  answered: ReadonlySet<AdAudienceRuleKind>,
): AdAudienceRuleProblem[] {
  return rules.flatMap((rule, index): AdAudienceRuleProblem[] => {
    const at = `rules.${String(index)}`;
    if (!answered.has(rule.kind)) {
      return [
        { field: at, code: 'unanswered', message: `Nothing here answers "${rule.kind}" yet.` },
      ];
    }
    if (rule.kind === 'retargeting') {
      return rule.withinDays > retargetingDays
        ? [
            {
              field: `${at}.withinDays`,
              code: 'beyond_retention',
              message: `Retargeting remembers ${String(retargetingDays)} days at most.`,
            },
          ]
        : [];
    }
    const foreign = rule.locationIds.filter((id) => !organizationLocations.has(id));
    return foreign.length === 0
      ? []
      : [
          {
            field: `${at}.locationIds`,
            code: 'not_a_location',
            message: 'Pick only the organization’s own locations.',
          },
        ];
  });
}

/* ---------------------------------------------------------------- config */

/**
 * `ads.audiences` — how many audiences an organization keeps, how long
 * retargeting remembers a viewer, and how many variants a campaign rotates
 * (PRD §12 q995: none of them is stated anywhere).
 */
export const AdsAudienceRulesSchema = z.strictObject({
  maxAudiencesPerOrganization: z.int().min(1).max(500),
  /** A retargeting rule's longest window; the Redis lists expire with it. */
  retargetingDays: z.int().min(1).max(AD_RETARGETING_DAYS_MAX),
  maxVariantsPerCampaign: z.int().min(1).max(20),
});
export type AdsAudienceRules = z.infer<typeof AdsAudienceRulesSchema>;

export const DEFAULT_AD_AUDIENCE_RULES: AdsAudienceRules = {
  maxAudiencesPerOrganization: 50,
  retargetingDays: 30,
  maxVariantsPerCampaign: 5,
};

/* ------------------------------------------------------------- the wire */

export const AdAudienceNameSchema = z.string().trim().min(1).max(AD_AUDIENCE_NAME_MAX);

/** `POST /organizations/:id/ads/audiences` and `PUT …/:audienceId`. */
export const AdAudienceWriteSchema = z.strictObject({
  name: AdAudienceNameSchema,
  rules: AdAudienceRulesSchema,
});
export type AdAudienceWrite = z.infer<typeof AdAudienceWriteSchema>;

/** An audience as its organization (and the console) reads it. Never a count, never a person. */
export const AdAudienceSchema = z.strictObject({
  id: IdSchema,
  organizationId: IdSchema,
  name: z.string(),
  rules: z.array(AdAudienceRuleSchema),
  /** Campaigns that are not yet completed or cancelled and name it; while any do, it cannot be deleted. */
  campaignsUsing: z.int().nonnegative(),
  createdAt: IsoDateTimeSchema,
  updatedAt: IsoDateTimeSchema,
});
export type AdAudience = z.infer<typeof AdAudienceSchema>;

export const AdAudienceListSchema = z.strictObject({ items: z.array(AdAudienceSchema) });
export type AdAudienceList = z.infer<typeof AdAudienceListSchema>;

/** `GET /admin/ads/audiences` — every organization's, a page at a time. */
export const AdAudiencePageSchema = z.strictObject({
  items: z.array(AdAudienceSchema),
  total: z.int().nonnegative(),
});
export type AdAudiencePage = z.infer<typeof AdAudiencePageSchema>;
