/**
 * What the 3D scene should look like for a view state (P62 · TASK-062).
 *
 * The pose is `poseFor` in `@jeiger/contracts` (`rps-projection.ts`), shared
 * with the phone since P63 · TASK-063; what the contracts answer is a skin
 * **id**, and this wrapper resolves it against the web's palette so
 * `use-three-scene.ts` can read colours off the pose as before. Pure, so the
 * scene's every state is a unit test without a WebGL context.
 */

import {
  poseFor as basePoseFor,
  type HandPose,
  type RpsHandKind,
  type RpsViewState,
  type SceneMood,
  type ScenePose as BaseScenePose,
} from '@jeiger/contracts';

import { arenaSkinOf, type ArenaSkin } from '@/lib/game/virtual-goods-stub';

export type { HandPose, SceneMood };

export interface ScenePose extends Omit<BaseScenePose, 'skin'> {
  readonly skin: ArenaSkin;
}

export function poseFor(
  state: RpsViewState,
  cycleSeconds: number,
  now: number,
  localPick: RpsHandKind | null,
): ScenePose {
  const pose = basePoseFor(state, cycleSeconds, now, localPick);
  return { ...pose, skin: arenaSkinOf(pose.skin) };
}
