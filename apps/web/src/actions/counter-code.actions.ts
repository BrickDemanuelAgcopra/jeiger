'use server';

/**
 * A sponsored click's counter code (q987 · `ADS-3`; ADR-144 §5; TASK-101p).
 *
 * The listing a visitor reached from an organization's sponsored link
 * remembers the unit's id (`AdHandoff`); this asks the API for that unit's
 * code, which the visitor shows at the till and the location's staff redeem.
 *
 * ## No session, same origin and CSRF
 *
 * `POST /ads/counter-codes` is `@Public()`: a visitor clicks ads too, and the
 * unit id the server minted is the credential. The session is forwarded when
 * there is one only because `apiFetch` always does. What still applies is
 * same origin and the CSRF token — another site must not mint codes through
 * this app's forwarding.
 *
 * Asking twice answers the same code, so a double press or a reload is
 * harmless and no idempotency key is needed.
 */

import { getTranslations } from 'next-intl/server';
import { AdCounterCodeSchema, AdImpressionIdSchema, type AdCounterCode } from '@jeiger/contracts';

import { ApiError, apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';
import { assertCsrf, assertSameOrigin, CSRF_FIELD, CsrfError } from '@/lib/server/csrf';
import { failure, success, type ActionResult } from '@/actions/action-result';

export async function counterCodeAction(
  _previous: ActionResult<AdCounterCode> | undefined,
  form: FormData,
): Promise<ActionResult<AdCounterCode>> {
  const t = await getTranslations('ads.counter');
  try {
    await assertSameOrigin();
    await assertCsrf(form.get(CSRF_FIELD));
  } catch (error) {
    if (error instanceof CsrfError) return failure(error.message, { code: 'forbidden' });
    throw error;
  }

  const unitId = AdImpressionIdSchema.safeParse(form.get('unitId'));
  if (!unitId.success) return failure(t('expired'), { code: 'unknown_unit' });

  try {
    const answer = await apiFetch<unknown>({
      method: 'POST',
      path: '/ads/counter-codes',
      body: { unitId: unitId.data },
      forward: await forwardedFromHeaders(),
    });
    return success(AdCounterCodeSchema.parse(answer));
  } catch (error) {
    if (!(error instanceof ApiError)) throw error;
    // A unit the API no longer knows, or whose window closed: the offer is over for this visit.
    const reason = error.denyReason;
    if (reason === 'unknown_unit' || reason === 'outside_window') {
      return failure(t('expired'), { code: reason });
    }
    return failure(t('unavailable'), { code: reason ?? error.code });
  }
}
