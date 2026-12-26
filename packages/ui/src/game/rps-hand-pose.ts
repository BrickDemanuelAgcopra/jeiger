/**
 * The signs' colours as custom properties the drawing's fills read. Their shape
 * and their palette steps are in `@jeiger/contracts` (`rps-hand-pose.ts`),
 * which the phone draws from too (TASK-297).
 */

import { RPS_SKIN_STEPS, type RpsHandKind } from '@jeiger/contracts';

type Skin = Readonly<Record<`--c-${string}`, string>>;

function skin(kind: RpsHandKind): Skin {
  return Object.fromEntries(
    Object.entries(RPS_SKIN_STEPS[kind]).map(([part, step]) => [
      `--c-${part}`,
      `var(--color-${step})`,
    ]),
  );
}

export const RPS_SKIN: Readonly<Record<RpsHandKind, Skin>> = {
  rock: skin('rock'),
  paper: skin('paper'),
  scissors: skin('scissors'),
};
