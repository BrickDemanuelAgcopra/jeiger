'use server';

/**
 * Setting up and retiring self check-in kiosks (P81b · `RST-1`; feature map
 * §22 row 4, "Configure kiosk").
 *
 * ## The token is answered once and is never readable again
 *
 * `POST …/kiosks` answers `{ kiosk, token }`; the API stores only the token's
 * SHA-256, so there is no route that could show it a second time. That makes
 * the success path of `createKiosk` the **only** moment the value exists
 * anywhere a person can see it, which is why it is returned in the action's
 * result for the form to render rather than revalidated into a list — a
 * revalidated page would re-read `GET …/kiosks`, which has no token in it, and
 * the value would be gone before anybody had typed it into the tablet.
 *
 * It is deliberately not put anywhere else on the way: not in a log line, not
 * in a revalidation, not in a redirect's query string.
 *
 * ## Creating is gated, revoking never is
 *
 * `@Requires('kiosk')` sits on the create route alone. A business whose plan
 * lapsed with a tablet on its counter must still be able to sign that tablet
 * out — a device it cannot revoke is a device it has lost control of.
 */

import { revalidatePath } from 'next/cache';
import { KioskWriteSchema, type Kiosk, type KioskCreated } from '@jeiger/contracts';

import { fromZod, success, type ActionResult } from '@/actions/action-result';
import { authorise } from '@/actions/guard';
import { languagesOf } from '@/lib/kiosk-languages';
import { businessPath } from '@/lib/routes';
import { apiFetch } from '@/lib/server/api-client';
import { apiFailure } from '@/lib/server/api-failure';
import { forwardedFromHeaders } from '@/lib/server/bff';

const MANAGE = 'permission.reservation.manage';

const base = (businessId: string): string => `/businesses/${encodeURIComponent(businessId)}/kiosks`;

type Write<T> = ActionResult<T>;

export async function createKiosk(
  _previous: Write<KioskCreated> | undefined,
  form: FormData,
): Promise<Write<KioskCreated>> {
  const businessId = String(form.get('businessId') ?? '');
  const allowed = await authorise(form, businessId, MANAGE);
  if (!allowed.ok) return allowed;

  const locale = String(form.get('locale') ?? '').trim();
  const parsed = KioskWriteSchema.safeParse({
    name: String(form.get('name') ?? '').trim(),
    ...(locale.length === 0 ? {} : { locale }),
    // P97c: the further languages a guest may switch the screen to, typed as a
    // list ("es, fr"). The schema refuses a repeat or the kiosk's own language.
    languages: languagesOf(String(form.get('languages') ?? '')),
  });
  if (!parsed.success) return fromZod(parsed.error, 'That kiosk could not be set up.');

  try {
    const created = await apiFetch<KioskCreated>({
      method: 'POST',
      path: base(businessId),
      body: parsed.data,
      accessToken: allowed.auth.token,
      forward: await forwardedFromHeaders(),
    });
    revalidatePath(businessPath(businessId, 'reservations/kiosks'));
    return success(created);
  } catch (error) {
    return apiFailure(error);
  }
}

/** Sign a kiosk out for good. The device's next request is a 401. */
export async function revokeKiosk(
  _previous: Write<readonly Kiosk[]> | undefined,
  form: FormData,
): Promise<Write<readonly Kiosk[]>> {
  const businessId = String(form.get('businessId') ?? '');
  const kioskId = String(form.get('kioskId') ?? '');
  const allowed = await authorise(form, businessId, MANAGE);
  if (!allowed.ok) return allowed;

  try {
    const kiosks = await apiFetch<readonly Kiosk[]>({
      method: 'POST',
      path: `${base(businessId)}/${encodeURIComponent(kioskId)}/revoke`,
      body: {},
      accessToken: allowed.auth.token,
      forward: await forwardedFromHeaders(),
    });
    revalidatePath(businessPath(businessId, 'reservations/kiosks'));
    return success(kiosks);
  } catch (error) {
    return apiFailure(error);
  }
}
