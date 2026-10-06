'use server';

/**
 * The data licensing consent switch (TASK-106r · `MON-3`; feature map §39
 * "consent rules"; P106d's `GET`/`PUT /me/data-licensing/consent`, PRD §12
 * q1117).
 *
 * A person's own answer to "may my activity be counted in licensed,
 * anonymised datasets?". The route asks no plan and no flag — a plan that
 * could withhold it would be selling the ability to say no — so neither does
 * this: same origin, CSRF and a session, then the write. Idempotent on the
 * API side, so a double submit stores the same answer.
 */

import {
  DataLicensingConsentSchema,
  DataLicensingConsentWriteSchema,
  type DataLicensingConsent,
} from '@jeiger/contracts';

import { failure, success, type ActionResult } from '@/actions/action-result';
import { ApiError, apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';
import { assertCsrf, assertSameOrigin, CSRF_FIELD, CsrfError } from '@/lib/server/csrf';
import { accessToken } from '@/lib/server/session';

/**
 * Store the answer the switch now shows. `granted` is the switch's own state
 * — on means "count me" — whatever the basis: under `opt_out` an explicit yes
 * is still an answer, and it outlives a change of basis.
 */
export async function setDataLicensingConsentAction(
  _previous: ActionResult<DataLicensingConsent> | undefined,
  form: FormData,
): Promise<ActionResult<DataLicensingConsent>> {
  try {
    await assertSameOrigin();
    await assertCsrf(form.get(CSRF_FIELD));
  } catch (error) {
    if (error instanceof CsrfError) return failure(error.message, { code: 'forbidden' });
    throw error;
  }

  const token = await accessToken();
  if (token === undefined) {
    return failure('Please sign in again.', { code: 'unauthenticated' });
  }

  const body = DataLicensingConsentWriteSchema.parse({ granted: form.get('granted') === 'on' });

  try {
    const answer = DataLicensingConsentSchema.parse(
      await apiFetch<unknown>({
        forward: await forwardedFromHeaders(),
        method: 'PUT',
        path: '/me/data-licensing/consent',
        body,
        accessToken: token,
      }),
    );
    return success(answer);
  } catch (error) {
    if (error instanceof ApiError && error.status < 500) {
      return failure(error.envelope.message, { code: error.code });
    }
    return failure('Your answer could not be saved. Nothing changed; please try again.', {
      code: 'unavailable',
    });
  }
}
