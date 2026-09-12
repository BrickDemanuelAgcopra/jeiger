import 'server-only';

/**
 * The Feature Flags console's reads (`FLAG-1`, feature map §37, §40 System).
 *
 * ## The wire shape is declared here, not imported
 *
 * `AdminFlagResponse` is a Nest DTO class in `apps/api`, which this app cannot
 * import — and should not: a shared class would put `@ApiProperty` decorators
 * and `class-validator` in a Next.js bundle. `@jeiger/contracts` carries the
 * *value* schemas (`FlagStateSchema`, `FlagTargetingSchema`,
 * `RolloutPercentSchema`) and this interface composes them, so the fields that
 * matter are still one definition and only the envelope is restated.
 *
 * ## `stored` is the field the console must not hide
 *
 * A flag with no row resolves from its shipped default, which is **off**. That
 * is different from a flag an administrator deliberately turned off, and an
 * operator deciding whether to touch it needs to know which they are looking
 * at — one is "nobody has ever configured this" and the other is a decision
 * somebody made and audited.
 */

import type { FlagKey, FlagState, FlagTargeting } from '@jeiger/contracts';

import { readApi, type ReadResult } from '@/lib/server/read';

/** One row of `GET /admin/flags`. */
export interface AdminFlag {
  readonly key: FlagKey;
  readonly description: string;
  /** Where the key comes from — the PRD or PDD section that named it. */
  readonly source: string;
  /** Entitlement feature keys this flag switches off in the `can()` pipeline. */
  readonly gates: readonly string[];
  readonly state: FlagState;
  readonly rolloutPct: number;
  readonly targeting: FlagTargeting;
  /** False when the flag has no row and is resolving from its shipped default. */
  readonly stored: boolean;
  readonly updatedBy: string | null;
  readonly updatedAt: string | null;
}

/** Every catalogued flag, whether or not it has a row. */
export async function listFlags(): Promise<ReadResult<AdminFlag[]>> {
  return readApi<AdminFlag[]>('/admin/flags');
}

/** One flag, for the targeting editor. */
export async function getFlag(key: string): Promise<ReadResult<AdminFlag>> {
  return readApi<AdminFlag>(`/admin/flags/${encodeURIComponent(key)}`);
}

/**
 * How a flag resolves right now, for an operator and nobody else.
 *
 * `/flags/evaluate` is the **public** route: it answers resolved booleans and
 * structurally nothing else, which is P08's acceptance criterion. Reading it
 * from the console as the signed-in operator is what makes the Feature Flags
 * screen able to say "and here is what that means for you" beside the rule —
 * and it is the same call P31's first acceptance criterion asserts changes
 * after a toggle.
 *
 * Its answer is for *this* caller's context. It is not the flag's state and the
 * screen must not present it as one: a flag in `rollout` at 10% is off for most
 * people and on for some, and both are correct.
 */
export async function evaluateFlags(): Promise<ReadResult<Record<string, boolean>>> {
  const result = await readApi<{ flags: Record<string, boolean> }>('/flags/evaluate');
  return result.ok ? { ok: true, data: result.data.flags } : result;
}
