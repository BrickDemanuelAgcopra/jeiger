'use server';

/**
 * The venue block (`BIZ-4`, feature map §7).
 *
 * ## Two gates, and they refuse different things
 *
 * `PUT /businesses/:id/venue` carries both
 * `@RequiresPermission('permission.business.edit', { scopeParam })` — *may this
 * person* — and `@Requires('venue.book')` — *may this listing*. The second runs
 * the `can()` pipeline, whose step 3 asks the category registry whether a
 * business of this kind can be a venue at all: a dentist marking itself a venue
 * is refused with `reason: 'mode'`, and no code in this app knows what a
 * dentist is.
 *
 * The screen renders the refusals differently because they have different
 * answers: a missing permission is "ask your owner", an ineligible category is
 * "this is not available for businesses like yours", and a plan denial is an
 * upgrade prompt.
 *
 * **They can only arrive here, not on the page.** `GET /me/can` has no
 * `categoryIds` — `BusinessCategoryContextGuard` puts them on the *write*
 * request and nowhere else — so a client-side `<Gate>` on `venue.book` would
 * resolve `mode` for every listing the moment any eligibility rule exists. The
 * venue page therefore always draws the form; see its header.
 *
 * ## Turning it off clears the numbers
 *
 * The API nulls capacity, pricing and availability when the capability goes
 * off, rather than leaving a stale price list that reappears the next time
 * somebody ticks the box. The form therefore does not need to send them, and
 * deliberately does not: a hidden field carrying last month's prices into an
 * "off" request is how they come back.
 */

import { revalidatePath } from 'next/cache';

import { fromZod, success, type ActionResult } from '@/actions/action-result';
import { authorise } from '@/actions/guard';
import { apiFailure } from '@/lib/server/api-failure';
import { businessPath } from '@/lib/routes';
import { apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';
import { VenueFormSchema, parseVenueForm } from '@/lib/venue-form';

const EDIT = 'permission.business.edit';

export async function setVenueAction(
  _previous: ActionResult<{ venueCapable: boolean }> | undefined,
  form: FormData,
): Promise<ActionResult<{ venueCapable: boolean }>> {
  const businessId = String(form.get('businessId') ?? '');
  const allowed = await authorise(form, businessId, EDIT);
  if (!allowed.ok) return allowed;

  const parsed = VenueFormSchema.safeParse(parseVenueForm(form));
  if (!parsed.success) return fromZod(parsed.error, 'That venue block could not be saved.');

  try {
    const updated = await apiFetch<{ venueCapable: boolean }>({
      method: 'PUT',
      path: `/businesses/${encodeURIComponent(businessId)}/venue`,
      body: parsed.data,
      accessToken: allowed.auth.token,
      forward: await forwardedFromHeaders(),
    });

    revalidatePath(businessPath(businessId, 'venue'));
    // The overview's badge row and the header's both read this.
    revalidatePath(businessPath(businessId));
    return success({ venueCapable: updated.venueCapable });
  } catch (error) {
    return apiFailure(error);
  }
}
