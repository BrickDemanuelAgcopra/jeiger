/**
 * The room's absolute state, projected for one viewer (P62 · TASK-062).
 *
 * The projection itself is `toViewState` in `@jeiger/contracts`
 * (`rps-projection.ts`), shared with the phone since P63 · TASK-063 — a rule
 * that decides which phase a screen shows must not be able to decide
 * differently on two surfaces. What stays here is the web's own answer to
 * "which cosmetics can this build draw?", bound in from the catalogue the
 * page read (P102c): an arena, a glow or a badge the catalogue does not know
 * is drawn as the default (PRD §12 q337, q1016).
 */

import {
  DEFAULT_ARENA_SKIN_ID,
  toViewState as project,
  type ArenaPresentation,
  type CosmeticsLookup,
  type ProjectionInput,
  type RpsViewState,
} from '@jeiger/contracts';

export type { ArenaPresentation, ProjectionInput };
export { toResolution } from '@jeiger/contracts';

type Resolvers = 'arenaSkinOf' | 'glowOf' | 'badgeOf';

export function toViewState(
  input: Omit<ProjectionInput, Resolvers>,
  lookup: CosmeticsLookup,
): RpsViewState {
  return project({
    ...input,
    arenaSkinOf: (reported) => lookup.arena(reported)?.sku ?? DEFAULT_ARENA_SKIN_ID,
    glowOf: (reported) => (lookup.glow(reported) === undefined ? null : reported),
    badgeOf: (reported) => lookup.badge(reported),
  });
}
