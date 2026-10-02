/**
 * The lead-routing builder's vocabulary (P101h · `ADS-3` over P101b's
 * `PUT /organizations/:id/lead-routing`; feature map §27 row 1 "lead routing").
 *
 * The wire is an ordered list of rules, each `when` a list of conditions (all
 * must match) and an `action`, plus a required `fallback` — the closed
 * vocabulary in `@jeiger/contracts`' `organization-routing.ts`. The builder
 * draws a rule **by kind** (one box per condition kind, in
 * `LEAD_ROUTING_CONDITION_KINDS` order), so:
 *
 * - `draftOf` reads a saved rule into one condition per kind; a saved rule
 *   holding a **second** condition of a kind (only the API could have written
 *   it) keeps that condition untouched in `extra` and sends it back, so a
 *   resave never changes what it matches (the P100k rule);
 * - `routingInputOf` builds the wire in that same kind order, so a refusal at
 *   `rules.1.when.2.businessIds.0` maps back to the box that holds it
 *   (`routingErrorKeyOf`);
 * - a saved id the choice lists no longer offer (a location that left, a
 *   deleted group) is **drawn ticked and kept**: the save then refuses it at
 *   its path, and the person unticks it — it is never dropped silently.
 *
 * Who may be named is the team read: an account holding
 * `permission.inbox.manage` through a grant at the organization or one of its
 * groups, computed with the contracts' own `permissionsForGrants` — the rule
 * the save's validator asks (q967), never a role list copied here.
 *
 * Pure and free of `server-only`: the builder, the Server Action and a unit
 * test share it.
 */

import {
  LEAD_ROUTING_CONDITION_KINDS,
  LeadRoutingInputSchema,
  permissionsForGrants,
  type LeadRoutingAction,
  type LeadRoutingCondition,
  type LeadRoutingInput,
  type OrganizationTeamGrant,
} from '@jeiger/contracts';

export type ConditionKind = (typeof LEAD_ROUTING_CONDITION_KINDS)[number];
export type ActionKind = LeadRoutingAction['kind'];

/** The permission a named person must hold — `LEAD_HANDLER_PERMISSION` in the API. */
export const LEAD_HANDLER_PERMISSION = 'permission.inbox.manage';

/** The hidden field the builder posts its rule set in. */
export const ROUTING_FIELD = 'routing';

export interface ActionDraft {
  readonly kind: ActionKind;
  /** `member`'s person. */
  readonly userId: string;
  /** `round_robin`'s people, in turn order. */
  readonly userIds: readonly string[];
}

export interface ConditionsDraft {
  /** `null` = this kind is not asked by the rule. */
  readonly location: readonly string[] | null;
  readonly location_group: readonly string[] | null;
  readonly category: readonly string[] | null;
  /** The box as typed; `null` = not asked. */
  readonly distance: string | null;
}

export interface RuleDraft {
  /** A stable key for React; never sent. */
  readonly key: string;
  readonly name: string;
  readonly conditions: ConditionsDraft;
  /** Conditions beyond the first of each kind, carried back unchanged. */
  readonly extra: readonly LeadRoutingCondition[];
  readonly action: ActionDraft;
}

export interface RoutingDraft {
  readonly rules: readonly RuleDraft[];
  readonly fallback: ActionDraft;
}

export const EMPTY_CONDITIONS: ConditionsDraft = {
  location: null,
  location_group: null,
  category: null,
  distance: null,
};

export const LOCATION_TEAM: ActionDraft = { kind: 'location_team', userId: '', userIds: [] };

export function actionDraftOf(action: LeadRoutingAction): ActionDraft {
  switch (action.kind) {
    case 'member':
      return { kind: 'member', userId: action.userId, userIds: [] };
    case 'round_robin':
      return { kind: 'round_robin', userId: '', userIds: [...action.userIds] };
    case 'location_team':
      return LOCATION_TEAM;
  }
}

export function actionOf(draft: ActionDraft): LeadRoutingAction {
  switch (draft.kind) {
    case 'member':
      return { kind: 'member', userId: draft.userId };
    case 'round_robin':
      return { kind: 'round_robin', userIds: [...draft.userIds] };
    case 'location_team':
      return { kind: 'location_team' };
  }
}

function ruleDraftOf(rule: LeadRoutingInput['rules'][number], key: string): RuleDraft {
  const seen = new Set<ConditionKind>();
  const extra: LeadRoutingCondition[] = [];
  const conditions: { -readonly [K in keyof ConditionsDraft]: ConditionsDraft[K] } = {
    ...EMPTY_CONDITIONS,
  };
  for (const condition of rule.when) {
    if (seen.has(condition.kind)) {
      extra.push(condition);
      continue;
    }
    seen.add(condition.kind);
    switch (condition.kind) {
      case 'location':
        conditions.location = [...condition.businessIds];
        break;
      case 'location_group':
        conditions.location_group = [...condition.groupIds];
        break;
      case 'category':
        conditions.category = [...condition.categoryIds];
        break;
      case 'distance':
        conditions.distance = String(condition.maxKm);
        break;
    }
  }
  return { key, name: rule.name, conditions, extra, action: actionDraftOf(rule.action) };
}

/** A saved rule set as the builder holds it. Keys are positional and stable for this render. */
export function draftOf(routing: LeadRoutingInput): RoutingDraft {
  return {
    rules: routing.rules.map((rule, index) => ruleDraftOf(rule, `saved-${String(index)}`)),
    fallback: actionDraftOf(routing.fallback),
  };
}

/** The conditions a rule draft asks, in the kind order the builder draws them. */
export function conditionsOf(draft: RuleDraft): LeadRoutingCondition[] {
  const built: LeadRoutingCondition[] = [];
  for (const kind of LEAD_ROUTING_CONDITION_KINDS) {
    switch (kind) {
      case 'location':
        if (draft.conditions.location !== null) {
          built.push({ kind, businessIds: [...draft.conditions.location] });
        }
        break;
      case 'location_group':
        if (draft.conditions.location_group !== null) {
          built.push({ kind, groupIds: [...draft.conditions.location_group] });
        }
        break;
      case 'category':
        if (draft.conditions.category !== null) {
          built.push({ kind, categoryIds: [...draft.conditions.category] });
        }
        break;
      case 'distance':
        if (draft.conditions.distance !== null) {
          // An empty or unreadable box is sent as NaN, so the schema refuses it at its path.
          const typed = draft.conditions.distance.trim();
          built.push({ kind, maxKm: typed.length === 0 ? Number.NaN : Number(typed) });
        }
        break;
    }
  }
  return [...built, ...draft.extra];
}

/** The wire body, exactly as `PUT …/lead-routing` takes it. */
export function routingInputOf(draft: RoutingDraft): LeadRoutingInput {
  return {
    rules: draft.rules.map((rule) => ({
      name: rule.name.trim(),
      when: conditionsOf(rule),
      action: actionOf(rule.action),
    })),
    fallback: actionOf(draft.fallback),
  };
}

/* ------------------------------------------------------------ the people */

/**
 * Everybody the team read shows holding `permission.inbox.manage` through a
 * grant at the organization or one of its groups, once each, in the team's
 * order — the people a rule may name.
 */
export function leadHandlersOf(grants: readonly OrganizationTeamGrant[]): string[] {
  const handlers: string[] = [];
  for (const grant of grants) {
    if (handlers.includes(grant.userId)) continue;
    const confers = permissionsForGrants([
      { role: grant.role, scopeId: null, modules: grant.modules },
    ]);
    if (confers.includes(LEAD_HANDLER_PERMISSION)) handlers.push(grant.userId);
  }
  return handlers;
}

/* ------------------------------------------------------------ the errors */

/**
 * Where a refusal's path is drawn: `rules.<n>.<kind>` for a condition box,
 * `rules.<n>.action`, `rules.<n>.name`, `rules.<n>` for the rule as a whole,
 * `fallback`, or `rules` for the list (too many). The condition's position is
 * read back through the body that was sent, because the wire names it by
 * position and the builder draws it by kind.
 */
export function routingErrorKeyOf(path: string, sent: LeadRoutingInput): string {
  const parts = path.split('.');
  if (parts[0] === 'fallback') return 'fallback';
  if (parts[0] !== 'rules' || parts[1] === undefined || !/^\d+$/u.test(parts[1])) return 'rules';
  const rule = `rules.${parts[1]}`;
  const field = parts[2];
  if (field === 'name' || field === 'action') return `${rule}.${field}`;
  if (field === 'when') {
    const when = sent.rules[Number(parts[1])]?.when ?? [];
    const index = Number(parts[3]);
    const condition = when[index];
    // The first condition of a kind is that kind's box; a second one is carried (`extra`).
    const drawn =
      condition !== undefined &&
      when.findIndex((candidate) => candidate.kind === condition.kind) === index;
    return drawn ? `${rule}.${condition.kind}` : rule;
  }
  return rule;
}

export interface RoutingProblem {
  readonly path: string;
  readonly message: string;
}

/** The problems the schema finds before anything is sent — the save still judges the rest. */
export function routingShapeProblems(input: LeadRoutingInput): RoutingProblem[] {
  const parsed = LeadRoutingInputSchema.safeParse(input);
  if (parsed.success) return [];
  return parsed.error.issues.map((issue) => ({
    path: issue.path.map(String).join('.'),
    message: issue.message,
  }));
}

/** Grouped by where each is drawn. */
export function routingErrorsByKey(
  problems: readonly RoutingProblem[],
  sent: LeadRoutingInput,
): Readonly<Record<string, readonly string[]>> {
  const grouped: Record<string, string[]> = {};
  for (const problem of problems) {
    const key = routingErrorKeyOf(problem.path, sent);
    (grouped[key] ??= []).push(problem.message);
  }
  return grouped;
}

/* ------------------------------------------------------------ the log */

/** `?cursor=` read against the API's keyset shape (`<epoch ms>.<route id>`), or nothing. */
export function routeCursorOf(value: unknown): string | undefined {
  return typeof value === 'string' && /^\d{1,15}\.[0-9a-f-]{36}$/u.test(value) ? value : undefined;
}

/**
 * A refused save's problems, from the envelope's `details.fieldErrors`. The
 * routing service answers `validateLeadRouting`'s problems as they are —
 * `{ path, code, message }` — so this reads `path` (and `field`, the shape
 * other modules answer), never dropping one it cannot place.
 */
export function routingRefusalProblems(
  details: Readonly<Record<string, unknown>> | undefined,
): RoutingProblem[] {
  const list = details?.['fieldErrors'];
  if (!Array.isArray(list)) return [];
  return list.flatMap((entry: unknown) => {
    if (typeof entry !== 'object' || entry === null) return [];
    const { path, field, message } = entry as Record<string, unknown>;
    const at = typeof path === 'string' ? path : typeof field === 'string' ? field : undefined;
    return at !== undefined && typeof message === 'string' ? [{ path: at, message }] : [];
  });
}
