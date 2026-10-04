/**
 * This person's experiment arms, and "this arm was just shown" (TASK-105e ·
 * `FLAG-1`; ADR-160 §3, §7). The phone's twin of the web's
 * `lib/server/experiments.ts` and its exposure BFF.
 *
 * ## The read records nothing
 *
 * `GET /experiments/assignments` answers every surface — the caller's arm, or
 * `null` for the status quo — and writes no row, so a screen may read every
 * arm and draw only the ones it renders. Every failure (signed out, the API
 * down, a shape this build does not recognise) is `null` for every surface,
 * which is the status quo by the experiments' own rule: an arm is a variant or
 * `null`, never a reason.
 *
 * ## An exposure carries no arm
 *
 * `POST /experiments/:surface/exposures` sends the surface and the platform
 * hint only; the API recomputes the arm and records that (ADR-160 §3). The
 * phone's platform is stated the way every other read states it
 * (`clientPlatform`), because an experiment's audience is the flags'
 * targeting, which may name a platform.
 */

import {
  EXPERIMENT_SURFACES,
  ExperimentAssignmentsSchema,
  ExperimentExposureSchema,
  ExperimentHintsSchema,
  type ExperimentExposure,
  type ExperimentSurface,
} from '@jeiger/contracts';

import { clientPlatform } from '../platform';
import { api, query } from './client';

export type MyArms = Readonly<Record<ExperimentSurface, string | null>>;

/** Every surface at the status quo. */
export function noArms(): MyArms {
  return Object.fromEntries(EXPERIMENT_SURFACES.map((surface) => [surface.key, null])) as Record<
    ExperimentSurface,
    null
  >;
}

/** Every arm this person is in, or `null` per surface. Never throws. */
export async function myArms(): Promise<MyArms> {
  try {
    const { assignments } = await api(
      { path: `/experiments/assignments${query({ platform: clientPlatform() })}` },
      ExperimentAssignmentsSchema,
    );
    return { ...noArms(), ...assignments };
  } catch {
    return noArms();
  }
}

/** This person's arm on `surface`, or `null` — draw the status quo. */
export async function myArmOf(surface: ExperimentSurface): Promise<string | null> {
  return (await myArms())[surface];
}

/** Record that this person was just shown their arm on `surface`. */
export async function postExposure(surface: ExperimentSurface): Promise<ExperimentExposure> {
  const body = ExperimentHintsSchema.parse({ platform: clientPlatform() });
  return api(
    { method: 'POST', path: `/experiments/${encodeURIComponent(surface)}/exposures`, body },
    ExperimentExposureSchema,
  );
}
