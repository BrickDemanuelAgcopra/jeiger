'use client';

/**
 * Posts "shown" for one experiment surface once the arm is on screen
 * (TASK-105c · `FLAG-1`; ADR-160 §3).
 *
 * A page renders this **only beside the arm it drew, and only when the person
 * has one** (`myArmOf` answered a variant): the status quo shown to somebody in
 * no arm is not an exposure. The effect runs after the browser painted, which
 * a prefetch or a render nobody saw never reaches.
 *
 * Fire and forget: the API keeps one row per person per experiment and writes
 * it at most hourly, so a remount, a revisit or React's development double
 * effect costs a request and changes nothing; a failure is nobody's business
 * on this page. It renders nothing.
 */

import { useEffect } from 'react';
import type { ExperimentSurface } from '@jeiger/contracts';

import { readCsrfCookie } from '@/lib/client/csrf-client';
import { CSRF_HEADER } from '@/lib/csrf-field';

export function exposureUrl(surface: ExperimentSurface): string {
  return `/api/experiments/${encodeURIComponent(surface)}/exposures`;
}

export function ExposureBeacon({ surface }: { readonly surface: ExperimentSurface }): null {
  useEffect(() => {
    fetch(exposureUrl(surface), {
      method: 'POST',
      credentials: 'same-origin',
      keepalive: true,
      headers: { [CSRF_HEADER]: readCsrfCookie() },
    }).catch(() => undefined);
  }, [surface]);
  return null;
}
