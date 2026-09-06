/**
 * The runtime configuration catalogue (`CFG-1`).
 *
 * CLAUDE.md is explicit: product rules "live in the `config` table, never in
 * code". This file is not that table — it is the *schema* of that table: the
 * set of legal keys, the shape each value must take, and the documented
 * default. `apps/api`'s `config` module seeds and validates rows against it,
 * and the Super Admin's Central Settings screen renders it.
 *
 * Two rules keep this honest:
 *
 * 1. **Nothing here is invented.** Every key and every default is traceable to
 *    PDD §21 or feature map §38 via the `source` field.
 * 2. **A key with no documented default has `default: undefined`**, and the
 *    config module must refuse to boot until an administrator supplies one.
 *    Guessing a number here would silently turn an open product question into
 *    shipped behaviour.
 */

import { z } from 'zod';

/** Who the value applies to. Global keys may still be overridden per region by the config module. */
export type ConfigScope = 'global' | 'region';

export interface ConfigKeyDefinition<TSchema extends z.ZodType = z.ZodType> {
  /** The dotted key as written in the design docs. */
  readonly key: string;
  /** Validates any value written to the `config` table for this key. */
  readonly schema: TSchema;
  /** The documented default; `undefined` where the docs state none (see rule 2). */
  readonly default?: z.infer<TSchema>;
  readonly scope: ConfigScope;
  /** Where the key and its default come from — checked by review, not decoration. */
  readonly source: string;
  readonly description: string;
}

function define<TSchema extends z.ZodType>(
  definition: ConfigKeyDefinition<TSchema>,
): ConfigKeyDefinition<TSchema> {
  return definition;
}

/*
 * ---------------------------------------------------------------------------
 * PDD §21 — Appendix, Configuration Keys Introduced (all sixteen rows)
 * ---------------------------------------------------------------------------
 */

const rpsKeys = [
  define({
    key: 'rps.best_of',
    schema: z
      .int()
      .positive()
      .refine((n) => n % 2 === 1, 'best_of must be odd so a match cannot draw'),
    default: 3,
    scope: 'global',
    source: 'PDD §21',
    description: 'Games per match.',
  }),
  define({
    key: 'rps.cycle_minutes',
    schema: z.int().positive(),
    default: 30,
    scope: 'global',
    source: 'PDD §21',
    description: 'Pick window per cycle.',
  }),
  define({
    key: 'rps.reminders',
    schema: z.array(z.int().positive()),
    default: [10, 1],
    scope: 'global',
    source: 'PDD §21',
    description: 'Countdown reminder offsets, in minutes before the cycle closes.',
  }),
  define({
    key: 'rps.double_no_pick',
    schema: z.enum(['cancel', 'replay', 'challengee_wins']),
    default: 'replay',
    scope: 'global',
    source: 'PDD §21, §9.1',
    description: 'Resolution when neither player picks within the cycle.',
  }),
  define({
    key: 'rps.outage_grace_minutes',
    schema: z.int().positive(),
    default: 60,
    scope: 'global',
    source: 'PDD §21',
    description:
      'How long the game server may be unavailable before the event falls back to FIFTY_FIFTY.',
  }),
  define({
    key: 'rps.render_mode',
    schema: z.enum(['3d', '2d']),
    default: '3d',
    scope: 'global',
    source: 'PDD §21, §9.3',
    description: 'Client render mode; low-end devices fall back to 2D.',
  }),
] as const;

const eventKeys = [
  define({
    key: 'event.max_participants',
    schema: z.int().positive(),
    default: 50,
    scope: 'global',
    source: 'PDD §21',
    description: 'Meetup Event participant cap.',
  }),
  define({
    key: 'event.counter_proposal_max_rounds',
    schema: z.int().positive(),
    default: 3,
    scope: 'global',
    source: 'PDD §21, §8.2',
    description: 'Renegotiation bound; the participant is Rejected once rounds exceed it.',
  }),
  define({
    key: 'event.invite_expiry_hours',
    schema: z.int().positive(),
    default: 72,
    scope: 'global',
    source: 'PDD §21, §8.4',
    description: 'Invitation link expiry.',
  }),
  define({
    key: 'event.charge_at',
    schema: z.enum(['on_confirm', 'T-24h', 'after_event']),
    default: 'on_confirm',
    scope: 'global',
    source: 'PDD §21, §13',
    description: 'Settlement timing for cost-share charges.',
  }),
  define({
    key: 'event.counter.auto_reverify_venue',
    schema: z.boolean(),
    default: false,
    scope: 'global',
    source: 'PDD §21; PRD §12.1 question 3',
    description: 'Re-request venue availability when a counter-proposal changes the venue.',
  }),
  define({
    key: 'date_event.require_match',
    schema: z.boolean(),
    default: true,
    scope: 'global',
    source: 'PDD §21; PRD §12.1 question 1',
    description: 'Restrict Date Event invitees to existing matches.',
  }),
  define({
    key: 'venue.request_on_send',
    schema: z.boolean(),
    default: false,
    scope: 'global',
    source: 'PDD §21, §8.5',
    description: 'Request venue availability at event send rather than at confirmation.',
  }),
] as const;

const costShareKeys = [
  define({
    key: 'costshare.pct_steps',
    schema: z.array(z.int().min(0).max(100)).min(1),
    default: [10, 20, 30, 40, 50, 60, 70, 80, 90, 100],
    scope: 'global',
    source: 'PDD §21 ("[10..100 step 10]"), §8.3',
    description: 'Allowed custom apportionment percentages.',
  }),
  define({
    key: 'gift.expiry_days',
    schema: z.int().positive(),
    default: 90,
    scope: 'global',
    source: 'PDD §21',
    description: 'Unredeemed gift policy, in days.',
  }),
  define({
    key: 'masonry_featured_ratio',
    schema: z.int().positive(),
    default: 6,
    scope: 'region',
    source: 'PDD §21 ("1/6"), §7',
    description:
      'Featured interleave in the home feed, stored as the denominator N of "1 in N" so the value stays an integer.',
  }),
] as const;

/*
 * ---------------------------------------------------------------------------
 * Feature map §38 — Dating rules
 *
 * Only the keys the documents actually *name* appear here. Feature map §38
 * also lists "daily like quota", "refresh time" and "snooze durations" by
 * description alone; naming them is PRD §12 question 7, not this file's call.
 * ---------------------------------------------------------------------------
 */

const datingKeys = [
  define({
    key: 'match.default_expiry_hours',
    schema: z.int().positive(),
    default: 24,
    scope: 'global',
    source: 'Feature map §38; default from §15 ("24h first-move timer")',
    description: 'First-move window before a match expires.',
  }),
  define({
    key: 'match.extend_hours',
    schema: z.int().positive(),
    default: 72,
    scope: 'global',
    source: 'Feature map §38; default from §15 ("extend (+72h, limit)")',
    description: 'How long an extend adds to a match timer.',
  }),
  define({
    key: 'match.extend_limit',
    schema: z.int().positive(),
    // Feature map §15 says "limit" without a number; PRD §12 question 7.
    scope: 'global',
    source: 'Feature map §38, §15 — no documented default',
    description: 'Maximum number of extends per match.',
  }),
  define({
    key: 'discover.recommended_count',
    schema: z.int().positive(),
    default: 4,
    scope: 'global',
    source: 'Feature map §38; default from §15 ("4 Recommended for You")',
    description: 'Size of the daily "Recommended for You" set on the Discover tab.',
  }),
  define({
    key: 'dating.weights',
    schema: z.record(z.string(), z.number()),
    // PDD §10 names the key; no weights are stated anywhere. PRD §12 question 7.
    scope: 'global',
    source: 'PDD §10 — no documented default',
    description: 'Weighted scoring inputs for dating candidate ranking.',
  }),
] as const;

/** Every configuration key JEIGER knows about. */
export const CONFIG_KEYS = [
  ...rpsKeys,
  ...eventKeys,
  ...costShareKeys,
  ...datingKeys,
] as const satisfies readonly ConfigKeyDefinition[];

export type ConfigKey = (typeof CONFIG_KEYS)[number]['key'];

export const ConfigKeySchema = z.enum(
  CONFIG_KEYS.map((definition) => definition.key) as unknown as readonly [
    ConfigKey,
    ...ConfigKey[],
  ],
);

const byKey = new Map<string, ConfigKeyDefinition>(
  CONFIG_KEYS.map((definition) => [definition.key, definition]),
);

/** Look up a key's definition, or `undefined` if the key is not in the catalogue. */
export function configKey(key: string): ConfigKeyDefinition | undefined {
  return byKey.get(key);
}

/**
 * Validate a value read from the `config` table.
 *
 * Rows are administrator-supplied and arrive as JSON, so they are parsed like
 * any other untrusted boundary (CLAUDE.md: "Validate every boundary").
 */
export function parseConfigValue(key: string, value: unknown): z.ZodSafeParseResult<unknown> {
  const definition = byKey.get(key);
  if (definition === undefined) {
    return z.never().safeParse(value);
  }
  return definition.schema.safeParse(value);
}

/** Keys the config module must have an administrator value for before it can serve reads. */
export const CONFIG_KEYS_WITHOUT_DEFAULT: readonly string[] = CONFIG_KEYS.filter(
  (definition) => definition.default === undefined,
).map((definition) => definition.key);
