/**
 * Enterprise lead routing — `ADS-3` (P101b · TASK-101b; feature map §27 row 1
 * "lead routing", Super Admin "routing engine"; ADR-142 §1).
 *
 * An organization writes **rules over its locations' leads**: an ordered list,
 * the first whose every condition matches decides, and a **fallback** that
 * always decides when none does. A rule's action names **who handles the
 * lead** — never a different listing: the customer chose the listing, and the
 * lead's thread is that listing's (q964).
 *
 * | §27 / the task says       | here |
 * |---------------------------|------|
 * | location                  | condition `location` — the receiving listing is one of these |
 * | location group            | condition `location_group` — it is in one of these groups now |
 * | category                  | condition `category` — the lead's own category path names one of these (a lead with no category never matches) |
 * | postcode/distance         | condition `distance` — the customer's rounded point within `maxKm` of the listing's pin; **no postcode** is stored on any lead, so a postcode rule would be a lever that does nothing (q965) |
 * | a named team member       | action `member` |
 * | round-robin               | action `round_robin` — the next eligible member after the last one picked |
 * | (the listing's own inbox) | action `location_team` — nobody singled out; the listing's inbox team as before |
 *
 * **A dimension the lead cannot answer does not match** (the flag-targeting
 * rule): a receptionist message has no category and no point, so a rule
 * asking either passes it on. **An action whose people cannot take the lead
 * now passes it on too** — a named member who no longer holds
 * `permission.inbox.manage` at that listing is skipped — and the fallback ends
 * at `location_team` when its own people cannot, so a lead is never dropped.
 */

import { z } from 'zod';

import { IdSchema, IsoDateTimeSchema } from './primitives.js';

/**
 * What can be routed — the three ways a lead reaches a listing:
 *
 * - `service_lead` — a Request-a-Quote lead (`SVC-1`) delivered to the listing;
 * - `receptionist_message` — the AI receptionist took a message or qualified
 *   a lead on a call (`AIP-1`);
 * - `inbox_thread` — a customer opened a conversation with the listing (`INB-1`).
 *   A thread the platform opened about a lead or a booking is that subject's,
 *   never a second lead.
 */
export const LEAD_ROUTING_SOURCES = [
  'service_lead',
  'receptionist_message',
  'inbox_thread',
] as const;
export const LeadRoutingSourceSchema = z.enum(LEAD_ROUTING_SOURCES);
export type LeadRoutingSource = z.infer<typeof LeadRoutingSourceSchema>;

/** The furthest a `distance` condition may reach. */
export const LEAD_ROUTING_MAX_KM = 500;
export const LEAD_ROUTING_NAME_MAX = 120;
/** A list inside one condition or one action. */
export const LEAD_ROUTING_LIST_MAX = 200;

const IdList = z.array(IdSchema).min(1).max(LEAD_ROUTING_LIST_MAX);

/* ------------------------------------------------------------ conditions */

export const LeadRoutingConditionSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('location'), businessIds: IdList }),
  z.strictObject({ kind: z.literal('location_group'), groupIds: IdList }),
  z.strictObject({ kind: z.literal('category'), categoryIds: IdList }),
  z.strictObject({
    kind: z.literal('distance'),
    maxKm: z.number().positive().max(LEAD_ROUTING_MAX_KM),
  }),
]);
export type LeadRoutingCondition = z.infer<typeof LeadRoutingConditionSchema>;
export const LEAD_ROUTING_CONDITION_KINDS = [
  'location',
  'location_group',
  'category',
  'distance',
] as const satisfies readonly LeadRoutingCondition['kind'][];

/* --------------------------------------------------------------- actions */

export const LeadRoutingActionSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('member'), userId: IdSchema }),
  z.strictObject({
    kind: z.literal('round_robin'),
    userIds: z.array(IdSchema).min(2).max(LEAD_ROUTING_LIST_MAX),
  }),
  z.strictObject({ kind: z.literal('location_team') }),
]);
export type LeadRoutingAction = z.infer<typeof LeadRoutingActionSchema>;
export const LEAD_ROUTING_ACTION_KINDS = [
  'member',
  'round_robin',
  'location_team',
] as const satisfies readonly LeadRoutingAction['kind'][];

export const LeadRoutingRuleSchema = z.strictObject({
  name: z.string().trim().min(1).max(LEAD_ROUTING_NAME_MAX),
  /** Every condition must match (AND). At least one: a rule matching everything is the fallback. */
  when: z.array(LeadRoutingConditionSchema).min(1).max(10),
  action: LeadRoutingActionSchema,
});
export type LeadRoutingRule = z.infer<typeof LeadRoutingRuleSchema>;

/**
 * `PUT /organizations/:id/lead-routing` — the whole rule set, replaced at once.
 * The fallback is required: it is what makes "every lead is routed" a property
 * of the shape rather than of a configuration somebody remembered. Replacing
 * the set restarts every round-robin.
 */
export const LeadRoutingInputSchema = z.strictObject({
  rules: z.array(LeadRoutingRuleSchema),
  fallback: LeadRoutingActionSchema,
});
export type LeadRoutingInput = z.infer<typeof LeadRoutingInputSchema>;

export const LeadRoutingSchema = z.strictObject({
  organizationId: IdSchema,
  rules: z.array(LeadRoutingRuleSchema),
  fallback: LeadRoutingActionSchema,
  /** `null` until somebody saved a rule set: nothing is routed before. */
  updatedAt: IsoDateTimeSchema.nullable(),
});
export type LeadRouting = z.infer<typeof LeadRoutingSchema>;

/** One routed lead, as the organization's log shows it. */
export const LeadRouteSchema = z.strictObject({
  id: IdSchema,
  source: LeadRoutingSourceSchema,
  sourceId: IdSchema,
  businessId: IdSchema,
  /** The rule's position when it was routed; `null` = the fallback. */
  ruleIndex: z.int().nonnegative().nullable(),
  ruleName: z.string().nullable(),
  /** `null` = the listing's inbox team, nobody singled out. */
  assigneeUserId: IdSchema.nullable(),
  routedAt: IsoDateTimeSchema,
});
export type LeadRoute = z.infer<typeof LeadRouteSchema>;
export const LeadRouteListSchema = z.strictObject({
  items: z.array(LeadRouteSchema),
  nextCursor: z.string().nullable(),
});
export type LeadRouteList = z.infer<typeof LeadRouteListSchema>;

/* ------------------------------------------------------------- validating */

export interface LeadRoutingProblem {
  /** `rules.2.when.0.businessIds.1`, `fallback.userId`. */
  readonly path: string;
  readonly code:
    | 'too_many_rules'
    | 'not_a_location'
    | 'not_a_location_group'
    | 'not_a_team_member'
    | 'duplicate';
  readonly message: string;
}

/** What the server knows about the organization when a rule set is saved. */
export interface LeadRoutingContext {
  readonly maxRules: number;
  /** Its active locations' business ids. */
  readonly locationIds: ReadonlySet<string>;
  readonly groupIds: ReadonlySet<string>;
  /** Accounts that may be named: they handle leads across the organization or a group. */
  readonly memberIds: ReadonlySet<string>;
}

function checkAction(
  action: LeadRoutingAction,
  path: string,
  context: LeadRoutingContext,
  problems: LeadRoutingProblem[],
): void {
  const named =
    action.kind === 'member'
      ? [[`${path}.userId`, action.userId] as const]
      : action.kind === 'round_robin'
        ? action.userIds.map(
            (userId, index) => [`${path}.userIds.${String(index)}`, userId] as const,
          )
        : [];
  const seen = new Set<string>();
  for (const [at, userId] of named) {
    if (seen.has(userId)) {
      problems.push({ path: at, code: 'duplicate', message: 'Named twice in one round-robin.' });
    }
    seen.add(userId);
    if (!context.memberIds.has(userId)) {
      problems.push({
        path: at,
        code: 'not_a_team_member',
        message:
          'Not somebody who handles leads at this organization or one of its location groups.',
      });
    }
  }
}

/**
 * Every problem with a rule set, each at its path. Shape is the schema's job;
 * this is what only the organization's own facts can say. An empty list is a
 * set that may be saved.
 */
export function validateLeadRouting(
  input: LeadRoutingInput,
  context: LeadRoutingContext,
): LeadRoutingProblem[] {
  const problems: LeadRoutingProblem[] = [];
  if (input.rules.length > context.maxRules) {
    problems.push({
      path: 'rules',
      code: 'too_many_rules',
      message: `At most ${String(context.maxRules)} rules.`,
    });
  }
  for (const [ruleIndex, rule] of input.rules.entries()) {
    const at = `rules.${String(ruleIndex)}`;
    for (const [conditionIndex, condition] of rule.when.entries()) {
      const conditionAt = `${at}.when.${String(conditionIndex)}`;
      if (condition.kind === 'location') {
        for (const [index, id] of condition.businessIds.entries()) {
          if (!context.locationIds.has(id)) {
            problems.push({
              path: `${conditionAt}.businessIds.${String(index)}`,
              code: 'not_a_location',
              message: 'Not an active location of this organization.',
            });
          }
        }
      } else if (condition.kind === 'location_group') {
        for (const [index, id] of condition.groupIds.entries()) {
          if (!context.groupIds.has(id)) {
            problems.push({
              path: `${conditionAt}.groupIds.${String(index)}`,
              code: 'not_a_location_group',
              message: 'Not a location group of this organization.',
            });
          }
        }
      }
    }
    checkAction(rule.action, `${at}.action`, context, problems);
  }
  checkAction(input.fallback, 'fallback', context, problems);
  return problems;
}

/* --------------------------------------------------------------- deciding */

/** One lead, as the engine sees it. Facts it cannot answer are `null`. */
export interface LeadRoutingFacts {
  readonly businessId: string;
  /** The location groups holding the listing now. */
  readonly groupIds: readonly string[];
  /** The lead's own category and its ancestors; `null` when the lead has none. */
  readonly categoryPath: readonly string[] | null;
  /** From the listing's pin to the customer's rounded point; `null` when either is unknown. */
  readonly distanceKm: number | null;
}

export function leadConditionMatches(
  condition: LeadRoutingCondition,
  facts: LeadRoutingFacts,
): boolean {
  switch (condition.kind) {
    case 'location':
      return condition.businessIds.includes(facts.businessId);
    case 'location_group':
      return condition.groupIds.some((id) => facts.groupIds.includes(id));
    case 'category':
      return (
        facts.categoryPath !== null &&
        condition.categoryIds.some((id) => facts.categoryPath?.includes(id) === true)
      );
    case 'distance':
      return facts.distanceKm !== null && facts.distanceKm <= condition.maxKm;
  }
}

export interface LeadRoutingDecision {
  /** The rule that decided, or `null` for the fallback. */
  readonly ruleIndex: number | null;
  /** `null` = the listing's inbox team. */
  readonly assigneeUserId: string | null;
  /** The round-robin positions after this lead: rule index → next position (`-1` = the fallback). */
  readonly cursors: Readonly<Record<string, number>>;
}

/** The key a round-robin's position is kept under. */
export function leadRoutingCursorKey(ruleIndex: number | null): string {
  return ruleIndex === null ? 'fallback' : String(ruleIndex);
}

type ActionOutcome = { readonly assignee: string | null; readonly next?: number } | null;

function resolveAction(
  action: LeadRoutingAction,
  cursor: number,
  eligible: (userId: string) => boolean,
): ActionOutcome {
  switch (action.kind) {
    case 'location_team':
      return { assignee: null };
    case 'member':
      return eligible(action.userId) ? { assignee: action.userId } : null;
    case 'round_robin': {
      const size = action.userIds.length;
      const start = ((cursor % size) + size) % size;
      for (let step = 0; step < size; step += 1) {
        const position = (start + step) % size;
        const userId = action.userIds[position];
        if (userId !== undefined && eligible(userId)) {
          return { assignee: userId, next: (position + 1) % size };
        }
      }
      return null;
    }
  }
}

/**
 * Route one lead. Pure: the caller supplies who may take it at that listing
 * now (`eligible`) and the stored round-robin positions, and stores the
 * positions answered back.
 *
 * The first rule whose every condition matches **and whose action has
 * somebody eligible** decides; otherwise the fallback, and if the fallback's
 * people cannot take it either, the listing's inbox team. So every lead gets
 * exactly one decision.
 */
export function routeLead(
  routing: LeadRoutingInput,
  facts: LeadRoutingFacts,
  eligible: (userId: string) => boolean,
  cursors: Readonly<Record<string, number>> = {},
): LeadRoutingDecision {
  const decide = (ruleIndex: number | null, outcome: NonNullable<ActionOutcome>) => ({
    ruleIndex,
    assigneeUserId: outcome.assignee,
    cursors:
      outcome.next === undefined
        ? { ...cursors }
        : { ...cursors, [leadRoutingCursorKey(ruleIndex)]: outcome.next },
  });

  for (const [index, rule] of routing.rules.entries()) {
    if (!rule.when.every((condition) => leadConditionMatches(condition, facts))) continue;
    const outcome = resolveAction(rule.action, cursors[leadRoutingCursorKey(index)] ?? 0, eligible);
    if (outcome !== null) return decide(index, outcome);
  }
  const fallback = resolveAction(
    routing.fallback,
    cursors[leadRoutingCursorKey(null)] ?? 0,
    eligible,
  );
  return decide(null, fallback ?? { assignee: null });
}

/** Every account a rule set names, once — what eligibility must be asked about. */
export function leadRoutingMembers(routing: LeadRoutingInput): string[] {
  const named = new Set<string>();
  const add = (action: LeadRoutingAction): void => {
    if (action.kind === 'member') named.add(action.userId);
    if (action.kind === 'round_robin') for (const id of action.userIds) named.add(id);
  };
  for (const rule of routing.rules) add(rule.action);
  add(routing.fallback);
  return [...named];
}
