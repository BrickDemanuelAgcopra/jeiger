import 'server-only';

/**
 * This caller's experiment arms — `GET /experiments/assignments` with the
 * session and the edge headers (TASK-105c · `FLAG-1`; ADR-160).
 *
 * The read records nothing: an arm counts once it is **shown**, which is the
 * browser's to say (`ExposureBeacon`). So a page may read every arm and draw
 * only the ones it renders.
 *
 * Once per request (`cache`), like `myFlagsOf`, and never in a `"use cache"`
 * scope, which cannot read the session. Every failure — no session, the API
 * down, a shape this app does not recognise — answers `null` for every
 * surface, which is the status quo by the experiments' own rule (an arm is a
 * variant or `null`, never a reason).
 */

import { cache } from 'react';
import {
  EXPERIMENT_SURFACES,
  ExperimentAssignmentsSchema,
  type ExperimentSurface,
} from '@jeiger/contracts';

import { apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';
import { accessToken } from '@/lib/server/session';

export type MyArms = Readonly<Record<ExperimentSurface, string | null>>;

const noArms = (): MyArms =>
  Object.fromEntries(EXPERIMENT_SURFACES.map((surface) => [surface.key, null])) as Record<
    ExperimentSurface,
    null
  >;

const myArms = cache(async (): Promise<MyArms> => {
  const token = await accessToken();
  if (token === undefined) return noArms();
  try {
    const payload = await apiFetch<unknown>({
      path: '/experiments/assignments?platform=web',
      accessToken: token,
      forward: await forwardedFromHeaders(),
    });
    const parsed = ExperimentAssignmentsSchema.safeParse(payload);
    return parsed.success ? { ...noArms(), ...parsed.data.assignments } : noArms();
  } catch {
    return noArms();
  }
});

/** This caller's arm on `surface`, or `null` — show the status quo. */
export async function myArmOf(surface: ExperimentSurface): Promise<string | null> {
  return (await myArms())[surface];
}
