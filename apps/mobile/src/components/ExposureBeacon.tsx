/**
 * Posts "shown" for one experiment surface once the arm is on screen
 * (TASK-105e · `FLAG-1`; ADR-160 §3, §7). The phone's twin of the web's
 * `ExposureBeacon`.
 *
 * A screen renders this **only beside the arm it drew, and only when the
 * person has one** (`myArmOf` answered a variant): the status quo shown to
 * somebody in no arm is not an exposure. The effect runs once the screen has
 * committed — a read still loading, refused or empty draws no arm and mounts
 * no beacon.
 *
 * Fire and forget: the API keeps one row per person per experiment and writes
 * it at most hourly, so a remount or a re-read costs a request and changes
 * nothing; a failure is nobody's business on this screen. It renders nothing.
 */

import { useEffect } from 'react';
import type { ExperimentSurface } from '@jeiger/contracts';

import { postExposure } from '@/lib/api/experiments';

export function ExposureBeacon({ surface }: { readonly surface: ExperimentSurface }): null {
  useEffect(() => {
    postExposure(surface).catch(() => undefined);
  }, [surface]);
  return null;
}
