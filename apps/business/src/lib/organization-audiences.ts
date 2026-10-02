/**
 * The audience builder's vocabulary (P101l · `ADS-3` over P101g's
 * `POST`/`PUT /organizations/:id/ads/audiences`; feature map §26 row 4
 * "Audiences, retargeting"; ADR-145).
 *
 * An audience is a name and at most one rule of each kind, all of which must
 * match (`AdAudienceRulesSchema`). The builder draws a box per kind in
 * `AD_AUDIENCE_RULE_KINDS` order and builds the wire in that same order, so a
 * refusal the service answers by position (`rules.1.locationIds`) maps back to
 * the box that holds it (`audienceErrorKeyOf`). Nobody's membership exists to
 * show: a rule is drawn by its kind and bounds, and the builder never says how
 * many people match.
 *
 * Pure and free of `server-only`: the builder, the action and a unit test share it.
 */

import {
  AD_AUDIENCE_DAYS_MAX,
  AD_AUDIENCE_RULE_KINDS,
  AD_RETARGETING_DAYS_MAX,
  AD_RETARGETING_EVENTS,
  AdAudienceWriteSchema,
  type AdAudienceRule,
  type AdAudienceRuleKind,
  type AdAudienceWrite,
} from '@jeiger/contracts';

export const AUDIENCE_FIELD = 'audience';
export { AD_AUDIENCE_DAYS_MAX, AD_RETARGETING_DAYS_MAX, AD_RETARGETING_EVENTS };

export interface RuleDraft {
  /** `retargeting`'s event. */
  readonly event: (typeof AD_RETARGETING_EVENTS)[number];
  /** The days box as typed; unused by `followers`. */
  readonly withinDays: string;
  /** Unused by `retargeting`; empty is every location. */
  readonly locationIds: readonly string[];
}

export interface AudienceDraft {
  readonly name: string;
  /** `null` = the rule is not asked. */
  readonly rules: Readonly<Record<AdAudienceRuleKind, RuleDraft | null>>;
}

export const EMPTY_RULE: RuleDraft = { event: 'clicked', withinDays: '30', locationIds: [] };

export function emptyAudienceDraft(): AudienceDraft {
  return {
    name: '',
    rules: Object.fromEntries(AD_AUDIENCE_RULE_KINDS.map((kind) => [kind, null])) as Record<
      AdAudienceRuleKind,
      RuleDraft | null
    >,
  };
}

export function audienceDraftOf(audience: {
  readonly name: string;
  readonly rules: readonly AdAudienceRule[];
}): AudienceDraft {
  const draft = emptyAudienceDraft();
  const rules = { ...draft.rules };
  for (const rule of audience.rules) {
    rules[rule.kind] =
      rule.kind === 'retargeting'
        ? { event: rule.event, withinDays: String(rule.withinDays), locationIds: [] }
        : rule.kind === 'followers'
          ? { ...EMPTY_RULE, withinDays: '', locationIds: [...rule.locationIds] }
          : {
              ...EMPTY_RULE,
              withinDays: String(rule.withinDays),
              locationIds: [...rule.locationIds],
            };
  }
  return { name: audience.name, rules };
}

function days(text: string): number {
  const trimmed = text.trim();
  // An empty or unreadable box is sent as NaN, so the schema refuses it at its path.
  return trimmed.length === 0 ? Number.NaN : Number(trimmed);
}

/** The wire body, in the kinds' order. */
export function audienceWriteOf(draft: AudienceDraft): AdAudienceWrite {
  const rules: AdAudienceRule[] = [];
  for (const kind of AD_AUDIENCE_RULE_KINDS) {
    const rule = draft.rules[kind];
    if (rule === null) continue;
    if (kind === 'retargeting') {
      rules.push({ kind, event: rule.event, withinDays: days(rule.withinDays) });
    } else if (kind === 'followers') {
      rules.push({ kind, locationIds: [...rule.locationIds] });
    } else {
      rules.push({ kind, withinDays: days(rule.withinDays), locationIds: [...rule.locationIds] });
    }
  }
  return { name: draft.name.trim(), rules };
}

/** The problems the schema finds before anything is sent. */
export function audienceShapeProblems(write: AdAudienceWrite): { path: string; message: string }[] {
  const parsed = AdAudienceWriteSchema.safeParse(write);
  return parsed.success
    ? []
    : parsed.error.issues.map((issue) => ({
        path: issue.path.map(String).join('.'),
        message: issue.message,
      }));
}

/** Where a refusal is drawn: `name`, `rules.<kind>`, or `rules` for the set as a whole. */
export function audienceErrorKeyOf(path: string, sent: AdAudienceWrite): string {
  const parts = path.split('.');
  if (parts[0] === 'name') return 'name';
  if (parts[0] !== 'rules' || parts[1] === undefined || !/^\d+$/u.test(parts[1])) return 'rules';
  const rule = sent.rules[Number(parts[1])];
  return rule === undefined ? 'rules' : `rules.${rule.kind}`;
}

/** A saved rule by its kind and bounds — the list's summary — with the organization's own location names. */
export function audienceRuleText(
  rule: AdAudienceRule,
  locationName: (id: string) => string,
): {
  readonly kind: AdAudienceRuleKind;
  readonly days: number | null;
  readonly event: string | null;
  readonly where: string | null;
} {
  if (rule.kind === 'retargeting') {
    return { kind: rule.kind, days: rule.withinDays, event: rule.event, where: null };
  }
  const where =
    rule.locationIds.length === 0 ? null : rule.locationIds.map(locationName).join(', ');
  return {
    kind: rule.kind,
    days: rule.kind === 'followers' ? null : rule.withinDays,
    event: null,
    where,
  };
}
