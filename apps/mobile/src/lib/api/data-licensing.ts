/**
 * The data licensing consent answer on the phone (TASK-106h · `MON-3`; feature
 * map §39 "consent rules"; PRD §12 q1117; ADR-165 §3) — the twin of the web's
 * `lib/server/data-licensing.ts` and `actions/data-licensing.actions.ts`.
 *
 * `GET`/`PUT /me/data-licensing/consent`: whether this person's activity may be
 * counted in licensed, anonymised datasets. The route asks no plan and no flag
 * — a plan that could withhold it would be selling the ability to say no — so
 * neither does this. Idempotent on the API side, so a repeated press stores the
 * same answer.
 */

import {
  DataLicensingConsentSchema,
  DataLicensingConsentWriteSchema,
  type DataLicensingConsent,
} from '@jeiger/contracts';

import { ApiError, api } from './client';

/**
 * The person's answer and the basis that decides what silence means. `null`
 * for any failure: the screen says the answer could not be read rather than
 * drawing a switch in a state nobody stored.
 */
export async function myDataLicensingConsent(): Promise<DataLicensingConsent | null> {
  try {
    return await api({ path: '/me/data-licensing/consent' }, DataLicensingConsentSchema);
  } catch {
    return null;
  }
}

/** What a refused write says: the API's own sentence below 500, else nothing changed. */
export const CONSENT_UNSAVED = 'Your answer could not be saved. Nothing changed; please try again.';

/**
 * Store the answer the switch now shows — on means "count me" — whatever the
 * basis: under `opt_out` an explicit yes is still an answer, and it outlives a
 * change of basis. Resolves the stored answer, or a sentence on refusal.
 */
export async function setDataLicensingConsent(
  granted: boolean,
): Promise<{ ok: true; consent: DataLicensingConsent } | { ok: false; message: string }> {
  const body = DataLicensingConsentWriteSchema.parse({ granted });
  try {
    const consent = await api(
      { method: 'PUT', path: '/me/data-licensing/consent', body },
      DataLicensingConsentSchema,
    );
    return { ok: true, consent };
  } catch (caught) {
    if (caught instanceof ApiError && caught.status < 500) {
      return { ok: false, message: caught.message };
    }
    return { ok: false, message: CONSENT_UNSAVED };
  }
}
