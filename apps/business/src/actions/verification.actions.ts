'use server';

/**
 * Business and licence verification (`BIZ-2`, `VER-2`; feature map §7, §30).
 *
 * ## Two kinds, one route
 *
 * `business` proves the listing is yours; `license` proves a trade licence is
 * current. They differ in what a reviewer looks for and in which badge they
 * earn, and that is `kind` rather than two endpoints. `organizer` is the third
 * kind in the catalogue and belongs to a group rather than a listing, so it is
 * not offered here.
 *
 * ## Documents are media ids, uploaded first
 *
 * The same rule as every other upload in this app: `POST /api/media` validated
 * the bytes and stripped the metadata, and what travels here is the id. A
 * licence photograph carrying the GPS tag of somebody's home is exactly what
 * that pipeline exists to prevent.
 *
 * ## The badge expires with the document
 *
 * `expiresAt` is the licence's own expiry, not a review deadline — the platform
 * sweeps expired verifications and drops the badge. Sending it is how a
 * business avoids being asked to re-verify at an arbitrary interval.
 */

import { revalidatePath } from 'next/cache';

import { fromZod, success, type ActionResult } from '@/actions/action-result';
import { authorise } from '@/actions/guard';
import { apiFailure } from '@/lib/server/api-failure';
import { businessPath } from '@/lib/routes';
import { apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';
import { VerificationFormSchema } from '@/lib/verification-form';

const EDIT = 'permission.business.edit';

export async function submitVerificationAction(
  _previous: ActionResult<{ verificationId: string }> | undefined,
  form: FormData,
): Promise<ActionResult<{ verificationId: string }>> {
  const businessId = String(form.get('businessId') ?? '');
  const allowed = await authorise(form, businessId, EDIT);
  if (!allowed.ok) return allowed;

  const parsed = VerificationFormSchema.safeParse({
    kind: form.get('kind'),
    documentMediaIds: form
      .getAll('documentMediaIds')
      .map((value) => String(value))
      .filter((value) => value.length > 0),
    reference: emptyToNull(String(form.get('reference') ?? '')),
    expiresAt: emptyToNull(String(form.get('expiresAt') ?? '')),
  });
  if (!parsed.success) return fromZod(parsed.error, 'That submission could not be made.');

  try {
    const created = await apiFetch<{ id: string }>({
      method: 'POST',
      path: `/businesses/${encodeURIComponent(businessId)}/verifications`,
      body: parsed.data,
      accessToken: allowed.auth.token,
      forward: await forwardedFromHeaders(),
    });

    revalidatePath(businessPath(businessId, 'verification'));
    return success({ verificationId: created.id });
  } catch (error) {
    return apiFailure(error);
  }
}

function emptyToNull(value: string): string | null {
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed;
}
