/**
 * Server sections and rotation (TASK-331 · `RST-8`).
 *
 * A section is the tables one server works. A host seating a party wants to
 * know **whose turn it is**, so the floor suggests the next section by a rule
 * the venue picks:
 *
 * | Rule | Next is the server… |
 * | --- | --- |
 * | `last_seated` | …who was sat longest ago (never sat today goes first) |
 * | `current_covers` | …with the fewest guests at their tables right now |
 * | `total_covers` | …who has served the fewest guests today |
 *
 * It is a suggestion. The host seats whichever table they choose, and the next
 * read reflects it: under `last_seated`, the server just sat goes to the back
 * because their last seating is now the newest. A server marked off is never
 * suggested, and neither is a section with no server.
 *
 * The ordering is one pure function, so the dashboard, the API and the tests
 * cannot disagree about whose turn it is.
 */

import { z } from 'zod';

import { IdSchema, IsoDateTimeSchema } from './primitives.js';

export const FLOOR_ROTATION_RULES = ['last_seated', 'current_covers', 'total_covers'] as const;
export const FloorRotationRuleSchema = z.enum(FLOOR_ROTATION_RULES);
export type FloorRotationRule = z.infer<typeof FloorRotationRuleSchema>;

/** What a venue gets before it chooses: the rule a host would use with no system at all. */
export const DEFAULT_FLOOR_ROTATION_RULE: FloorRotationRule = 'last_seated';

/** `PUT /businesses/:id/floor/rotation`. */
export const FloorRotationWriteSchema = z.object({ rule: FloorRotationRuleSchema }).strict();
export type FloorRotationWrite = z.infer<typeof FloorRotationWriteSchema>;

/** `PUT /businesses/:id/floor/rotation/sections/:sectionId/duty`. */
export const FloorServerDutyWriteSchema = z.object({ onDuty: z.boolean() }).strict();
export type FloorServerDutyWrite = z.infer<typeof FloorServerDutyWriteSchema>;

/** One section's standing in today's rotation. */
export const FloorServerStandingSchema = z
  .object({
    sectionId: IdSchema,
    sectionName: z.string(),
    /** The server who works it, or `null` for a section nobody is assigned to. */
    staffUserId: IdSchema.nullable(),
    /** Their display name; `null` when the account has none to show. */
    serverName: z.string().nullable(),
    onDuty: z.boolean(),
    /** When a party was last sat in the section today, or `null` for not yet. */
    lastSeatedAt: IsoDateTimeSchema.nullable(),
    /** Guests at the section's tables right now. */
    currentCovers: z.int().min(0),
    /** Guests sat in the section today, gone or not. */
    totalCovers: z.int().min(0),
  })
  .strict();
export type FloorServerStanding = z.infer<typeof FloorServerStandingSchema>;

/** `GET /businesses/:id/floor/rotation`. */
export const FloorRotationViewSchema = z
  .object({
    rule: FloorRotationRuleSchema,
    /** Whose turn it is, or `null` when no section has a server on duty. */
    nextSectionId: IdSchema.nullable(),
    /** The sections in turn order: those that can be suggested first, then the rest. */
    sections: z.array(FloorServerStandingSchema),
  })
  .strict();
export type FloorRotationView = z.infer<typeof FloorRotationViewSchema>;

/** `GET /businesses/:id/floor/servers` — who may be chosen as a section's server. */
export const FloorServerOptionSchema = z
  .object({ userId: IdSchema, name: z.string().nullable() })
  .strict();
export const FloorServerOptionListSchema = z
  .object({ items: z.array(FloorServerOptionSchema) })
  .strict();
export type FloorServerOption = z.infer<typeof FloorServerOptionSchema>;

/** A section a party may be suggested for: somebody works it, and they are on. */
export function inRotation(standing: Pick<FloorServerStanding, 'staffUserId' | 'onDuty'>): boolean {
  return standing.staffUserId !== null && standing.onDuty;
}

type Rotating = Pick<
  FloorServerStanding,
  | 'sectionId'
  | 'sectionName'
  | 'staffUserId'
  | 'onDuty'
  | 'lastSeatedAt'
  | 'currentCovers'
  | 'totalCovers'
>;

/** Never sat today sorts before everybody who was. */
function seatedKey(standing: Rotating): number {
  return standing.lastSeatedAt === null
    ? Number.NEGATIVE_INFINITY
    : Date.parse(standing.lastSeatedAt);
}

function byTurn(rule: FloorRotationRule): (a: Rotating, b: Rotating) => number {
  return (a, b) => {
    const first =
      rule === 'current_covers'
        ? a.currentCovers - b.currentCovers
        : rule === 'total_covers'
          ? a.totalCovers - b.totalCovers
          : 0;
    if (first !== 0) return first;
    // Every rule falls back to who was sat longest ago, then to a fixed order,
    // so two hosts looking at the same floor are told the same name.
    // Compared, never subtracted: two servers not yet sat are both minus
    // infinity, and their difference is not a number.
    const seatedA = seatedKey(a);
    const seatedB = seatedKey(b);
    if (seatedA < seatedB) return -1;
    if (seatedA > seatedB) return 1;
    return a.sectionName.localeCompare(b.sectionName) || a.sectionId.localeCompare(b.sectionId);
  };
}

/**
 * The sections in turn order: those in rotation first, by the rule; then the
 * ones that cannot be suggested (no server, or off), in a fixed order.
 */
export function rotationOrder<T extends Rotating>(
  standings: readonly T[],
  rule: FloorRotationRule,
): T[] {
  const turn = byTurn(rule);
  const eligible = standings.filter((standing) => inRotation(standing));
  const rest = standings.filter((standing) => !inRotation(standing));
  return [
    ...eligible.toSorted(turn),
    ...rest.toSorted(
      (a, b) =>
        a.sectionName.localeCompare(b.sectionName) || a.sectionId.localeCompare(b.sectionId),
    ),
  ];
}

/** Whose turn it is under the rule, or `null` when nobody can be suggested. */
export function nextSectionId(
  standings: readonly Rotating[],
  rule: FloorRotationRule,
): string | null {
  const first = rotationOrder(standings, rule)[0];
  return first !== undefined && inRotation(first) ? first.sectionId : null;
}
