/**
 * What the 3D scene should look like for a view state (P62 · TASK-062).
 *
 * The pose is `poseFor` in `@jeiger/contracts` (`rps-projection.ts`), shared
 * with the phone since P63 · TASK-063; what the contracts answer is SKUs —
 * the arena, and since P102c each hand's glow — and this wrapper resolves
 * them against the catalogue (`lib/game/cosmetics.ts`) so
 * `use-three-scene.ts` can read colours off the pose. Pure, so the scene's
 * every state is a unit test without a WebGL context.
 */

import {
  poseFor as basePoseFor,
  type CosmeticsLookup,
  type HandPose,
  type RpsHandKind,
  type RpsViewState,
  type SceneMood,
  type ScenePose as BaseScenePose,
} from '@jeiger/contracts';

import { arenaSkinFor, glowOf, type ArenaSkin } from '@/lib/game/cosmetics';

export type { HandPose, SceneMood };

export interface ScenePose extends Omit<BaseScenePose, 'skin' | 'glow'> {
  readonly skin: ArenaSkin;
  /** Each hand's lit colour: its seat's skin, or the arena's own glow. */
  readonly hands: { readonly me: string; readonly opponent: string };
}

export function poseFor(
  state: RpsViewState,
  cycleSeconds: number,
  now: number,
  localPick: RpsHandKind | null,
  lookup: CosmeticsLookup,
): ScenePose {
  const { skin, glow, ...pose } = basePoseFor(state, cycleSeconds, now, localPick);
  return {
    ...pose,
    skin: arenaSkinFor(lookup, skin, glow.me),
    hands: { me: glowOf(lookup, glow.me), opponent: glowOf(lookup, glow.opponent) },
  };
}
