'use server';

/**
 * The listing editor's writes (`BIZ-1`, feature map §7).
 *
 * ## The name is not here, and that is the whole of §7's "approve name changes"
 *
 * `PATCH /businesses/:id` refuses a `name` — `BusinessWriteSchema` is
 * `.strict()` and the API's DTO omits it — because feature map §7 puts
 * "Approve name changes" in the Super Admin column. A rename goes through
 * `requestListingChangeAction` in `submission.actions.ts`, which files a
 * `name_change` submission against the same queue an add or a claim goes to.
 * Accepting a name in the patch would be that approval step with no approval in
 * it.
 *
 * ## Every action re-reads the membership
 *
 * `authorise` is the first line of each, and it re-reads
 * `GET /me/businesses` rather than trusting the page that rendered the form. It
 * is not the authorisation — the API re-asks `RbacService.can` on the call that
 * follows — it is what makes the refusal readable.
 *
 * ## `revalidatePath` names the section, not the app
 *
 * A listing edit changes the listing screen and the overview's status line; it
 * does not change the inbox. Revalidating the whole layout on every save would
 * discard six cached reads to refresh one.
 */

import { revalidatePath } from 'next/cache';

import { failure, fromZod, success, type ActionResult } from '@/actions/action-result';
import { authorise } from '@/actions/guard';
import { businessPath } from '@/lib/routes';
import { ApiError, apiFetch } from '@/lib/server/api-client';
import { apiFailure } from '@/lib/server/api-failure';
import { forwardedFromHeaders } from '@/lib/server/bff';
import {
  ListingPatchSchema,
  ServiceAreaFormSchema,
  parseListingForm,
  parseServiceAreaForm,
} from '@/lib/listing-form';

const EDIT = 'permission.business.edit';

/** `PATCH /businesses/:id` — everything the editor may change without review. */
export async function saveListingAction(
  _previous: ActionResult<{ saved: true }> | undefined,
  form: FormData,
): Promise<ActionResult<{ saved: true }>> {
  const businessId = String(form.get('businessId') ?? '');
  const allowed = await authorise(form, businessId, EDIT);
  if (!allowed.ok) return allowed;

  const parsed = ListingPatchSchema.safeParse(parseListingForm(form));
  if (!parsed.success) return fromZod(parsed.error, 'Some of those values could not be saved.');

  try {
    await apiFetch({
      method: 'PATCH',
      path: `/businesses/${encodeURIComponent(businessId)}`,
      body: parsed.data,
      accessToken: allowed.auth.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    return apiFailure(error);
  }

  revalidatePath(businessPath(businessId, 'listing'));
  revalidatePath(businessPath(businessId));
  return success({ saved: true });
}

/** `PUT /businesses/:id/categories` — the filed-under list and its primary. */
export async function setCategoriesAction(
  _previous: ActionResult<{ saved: true }> | undefined,
  form: FormData,
): Promise<ActionResult<{ saved: true }>> {
  const businessId = String(form.get('businessId') ?? '');
  const allowed = await authorise(form, businessId, EDIT);
  if (!allowed.ok) return allowed;

  const categoryIds = form.getAll('categoryIds').map((value) => String(value));
  const primaryCategoryId = String(form.get('primaryCategoryId') ?? '');

  if (categoryIds.length === 0 || primaryCategoryId.length === 0) {
    return failure('Pick at least one category, and say which is the main one.', {
      code: 'validation_failed',
    });
  }

  try {
    await apiFetch({
      method: 'PUT',
      path: `/businesses/${encodeURIComponent(businessId)}/categories`,
      // The primary is always one of the list; the API refuses it otherwise,
      // and sending it separately is what lets a form express "these, and this
      // one first" without an ordering convention nobody can see.
      body: { categoryIds: [...new Set([...categoryIds, primaryCategoryId])], primaryCategoryId },
      accessToken: allowed.auth.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    return apiFailure(error);
  }

  revalidatePath(businessPath(businessId, 'listing'));
  return success({ saved: true });
}

/** `PUT /businesses/:id/attributes/:attributeId` — one amenity answer. */
export async function setAttributeAction(
  _previous: ActionResult<{ saved: true }> | undefined,
  form: FormData,
): Promise<ActionResult<{ saved: true }>> {
  const businessId = String(form.get('businessId') ?? '');
  const allowed = await authorise(form, businessId, EDIT);
  if (!allowed.ok) return allowed;

  const attributeId = String(form.get('attributeId') ?? '');
  const raw = form.getAll('value').map((value) => String(value));
  const type = String(form.get('type') ?? 'text');

  try {
    const value = coerceAttributeValue(type, raw);
    const path = `/businesses/${encodeURIComponent(businessId)}/attributes/${encodeURIComponent(attributeId)}`;

    /*
     * An empty answer *removes* the attribute rather than storing a falsy one.
     * `TAX-3` treats "not answered" and "answered no" as different facts —
     * "we did not say whether there is parking" is not "there is no parking" —
     * and a form with no way to unset would make the first unreachable.
     */
    if (value === undefined) {
      await apiFetch({
        method: 'DELETE',
        path,
        accessToken: allowed.auth.token,
        forward: await forwardedFromHeaders(),
      });
    } else {
      await apiFetch({
        method: 'PUT',
        path,
        body: { value },
        accessToken: allowed.auth.token,
        forward: await forwardedFromHeaders(),
      });
    }
  } catch (error) {
    return apiFailure(error);
  }

  revalidatePath(businessPath(businessId, 'listing'));
  return success({ saved: true });
}

/** `PUT /businesses/:id/highlights` — gated at the API by `@Requires('highlights')`. */
export async function setHighlightsAction(
  _previous: ActionResult<{ saved: true }> | undefined,
  form: FormData,
): Promise<ActionResult<{ saved: true }>> {
  const businessId = String(form.get('businessId') ?? '');
  const allowed = await authorise(form, businessId, EDIT);
  if (!allowed.ok) return allowed;

  try {
    await apiFetch({
      method: 'PUT',
      path: `/businesses/${encodeURIComponent(businessId)}/highlights`,
      body: { highlights: form.getAll('highlights').map((value) => String(value)) },
      accessToken: allowed.auth.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    return apiFailure(error);
  }

  revalidatePath(businessPath(businessId, 'listing'));
  return success({ saved: true });
}

/** `PUT|DELETE /businesses/:id/service-area` — §7's Business column (`TASK-033`). */
export async function setServiceAreaAction(
  _previous: ActionResult<{ saved: true }> | undefined,
  form: FormData,
): Promise<ActionResult<{ saved: true }>> {
  const businessId = String(form.get('businessId') ?? '');
  const allowed = await authorise(form, businessId, EDIT);
  if (!allowed.ok) return allowed;

  const path = `/businesses/${encodeURIComponent(businessId)}/service-area`;
  const shape = String(form.get('shape') ?? 'none');

  try {
    if (shape === 'none') {
      await apiFetch({
        method: 'DELETE',
        path,
        accessToken: allowed.auth.token,
        forward: await forwardedFromHeaders(),
      });
    } else {
      const parsed = ServiceAreaFormSchema.safeParse(parseServiceAreaForm(form));
      if (!parsed.success) {
        return fromZod(parsed.error, 'That service area could not be read.');
      }
      await apiFetch({
        method: 'PUT',
        path,
        body: parsed.data,
        accessToken: allowed.auth.token,
        forward: await forwardedFromHeaders(),
      });
    }
  } catch (error) {
    /*
     * A `DELETE` on a listing that never declared one answers 404, which is
     * not a failure of "stop declaring a service area" — the end state is the
     * one asked for. Swallowed rather than reported.
     */
    if (error instanceof ApiError && error.status === 404 && shape === 'none') {
      revalidatePath(businessPath(businessId, 'listing'));
      return success({ saved: true });
    }
    return apiFailure(error);
  }

  revalidatePath(businessPath(businessId, 'listing'));
  return success({ saved: true });
}

/** Shape an attribute answer by its `TAX-3` type. `undefined` means "unset it". */
function coerceAttributeValue(type: string, raw: readonly string[]): unknown {
  const present = raw.filter((value) => value.length > 0);

  if (type === 'boolean') {
    const first = present[0];
    return first === undefined ? undefined : first === 'true';
  }
  if (type === 'number') {
    const first = present[0];
    if (first === undefined) return undefined;
    const parsed = Number(first);
    return Number.isFinite(parsed) ? parsed : undefined;
  }
  if (type === 'multi_select') {
    return present.length === 0 ? undefined : present;
  }
  // `single_select` and `text` are both one string.
  return present[0];
}
