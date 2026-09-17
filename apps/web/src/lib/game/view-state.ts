/**
 * The room's absolute state, projected for one viewer (P62 · TASK-062).
 *
 * The projection itself is `toViewState` in `@jeiger/contracts`
 * (`rps-projection.ts`), shared with the phone since P63 · TASK-063 — a rule
 * that decides which phase a screen shows must not be able to decide
 * differently on two surfaces. What stays here is the web's own answer to
 * "which arena skins can this build draw?", bound in so callers keep the
 * P62 signature.
 */

import {
  toViewState as project,
  type ArenaPresentation,
  type ProjectionInput,
  type RpsViewState,
} from '@jeiger/contracts';

import { arenaSkinOf } from '@/lib/game/virtual-goods-stub';

export type { ArenaPresentation, ProjectionInput };
export { toResolution } from '@jeiger/contracts';

/** A skin this build cannot draw becomes the default (PRD §12 q337). */
const skinOf = (reported: string | null): string => arenaSkinOf(reported).id;

export function toViewState(input: Omit<ProjectionInput, 'arenaSkinOf'>): RpsViewState {
  return project({ ...input, arenaSkinOf: skinOf });
}
