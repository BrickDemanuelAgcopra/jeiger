'use server';

/**
 * The product catalogue's writes (`BIZ-3`, feature map §7).
 *
 * ## Four routes, not one, and the split is the API's
 *
 * `PATCH` edits content. `PUT /status` publishes or archives. `PUT /featured`
 * buys a masonry placement and `DELETE /featured` releases one. A single
 * "save" that accepted all four would be one gate with three things behind it:
 * `@Requires('masonry.featured.buy')` is on the feature route alone, and
 * moderation is a decision rather than a field.
 *
 * ## Un-featuring carries no entitlement, deliberately
 *
 * `DELETE /featured` has no `@Requires()` at the API. A business whose plan
 * lapsed must still be able to take its own product out of the paid pool, and a
 * gate there would trap them in a placement they can no longer pay for.
 *
 * ## Money is integer minor units, end to end
 *
 * The form takes a decimal because that is what people type; `toMinorUnits`
 * multiplies and rounds once, here, and nothing downstream sees a float.
 * CLAUDE.md's prohibition is absolute and this is the only place in the app
 * that converts.
 */

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';

import { failure, fromZod, success, type ActionResult } from '@/actions/action-result';
import { authorise } from '@/actions/guard';
import { apiFailure, apiFailureWithDetails } from '@/lib/server/api-failure';
import { businessPath } from '@/lib/routes';
import { apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';
import { ProductImagesSchema, ProductWriteSchema, parseProductForm } from '@/lib/product-form';

const MANAGE = 'permission.product.manage';

export async function createProductAction(
  _previous: ActionResult<{ productId: string }> | undefined,
  form: FormData,
): Promise<ActionResult<{ productId: string }>> {
  const businessId = String(form.get('businessId') ?? '');
  const allowed = await authorise(form, businessId, MANAGE);
  if (!allowed.ok) return allowed;

  const parsed = ProductWriteSchema.safeParse(parseProductForm(form));
  if (!parsed.success) return fromZod(parsed.error, 'That product could not be saved.');

  let productId: string;
  try {
    const created = await apiFetch<{ id: string }>({
      method: 'POST',
      path: `/businesses/${encodeURIComponent(businessId)}/products`,
      body: parsed.data,
      accessToken: allowed.auth.token,
      forward: await forwardedFromHeaders(),
    });
    productId = created.id;
  } catch (error) {
    return apiFailureWithDetails(error);
  }

  revalidatePath(businessPath(businessId, 'products'));

  /*
   * Photos chosen on the create screen (TASK-276) are held in the browser
   * until there is a product to own them: the editor needs the new id back to
   * upload them, then goes to the product itself.
   */
  if (form.get('photosStaged') === '1') return success({ productId });

  /*
   * Straight to the product, because a product's media is owned by
   * `(product, id)` and there is no id to own an image until the row exists.
   *
   * Outside the `try`: `redirect` throws a signal Next catches, and a `catch`
   * around it would swallow the navigation and report a failure for a product
   * that was created.
   */
  redirect(businessPath(businessId, `products/${productId}`));
}

export async function saveProductAction(
  _previous: ActionResult<{ productId: string }> | undefined,
  form: FormData,
): Promise<ActionResult<{ productId: string }>> {
  const businessId = String(form.get('businessId') ?? '');
  const productId = String(form.get('productId') ?? '');
  const allowed = await authorise(form, businessId, MANAGE);
  if (!allowed.ok) return allowed;

  const parsed = ProductWriteSchema.safeParse(parseProductForm(form));
  if (!parsed.success) return fromZod(parsed.error, 'That product could not be saved.');

  try {
    await apiFetch({
      method: 'PATCH',
      path: `/businesses/${encodeURIComponent(businessId)}/products/${encodeURIComponent(productId)}`,
      body: parsed.data,
      accessToken: allowed.auth.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    return apiFailureWithDetails(error);
  }

  revalidatePath(businessPath(businessId, 'products'));
  revalidatePath(businessPath(businessId, `products/${productId}`));
  return success({ productId });
}

/**
 * Save a product's photos, and nothing else, the moment they change.
 *
 * The photos used to ride the content form, so an upload was only staged until
 * somebody pressed Save — and Publish is a different form. On prod a merchant
 * uploaded a photo, pressed Publish, and the product went live with
 * `images: []` (2026-12-06). This writes `{ images }` alone (`PATCH` is
 * partial), so each upload, removal or reorder is stored when it happens and
 * the content form no longer carries the list at all.
 */
export async function saveProductImagesAction(
  _previous: ActionResult<{ images: string[] }> | undefined,
  form: FormData,
): Promise<ActionResult<{ images: string[] }>> {
  const businessId = String(form.get('businessId') ?? '');
  const productId = String(form.get('productId') ?? '');
  const allowed = await authorise(form, businessId, MANAGE);
  if (!allowed.ok) return allowed;

  const parsed = ProductImagesSchema.safeParse(
    form
      .getAll('images')
      .map(String)
      .filter((id) => id.length > 0),
  );
  if (!parsed.success) return fromZod(parsed.error, 'Those photos could not be saved.');

  try {
    await apiFetch({
      method: 'PATCH',
      path: `/businesses/${encodeURIComponent(businessId)}/products/${encodeURIComponent(productId)}`,
      body: { images: parsed.data },
      accessToken: allowed.auth.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    return apiFailure(error);
  }

  revalidatePath(businessPath(businessId, 'products'));
  revalidatePath(businessPath(businessId, `products/${productId}`));
  return success({ images: parsed.data });
}

/**
 * `draft`, `active` or `archived`.
 *
 * `pending` and `rejected` are the moderator's and are not offered: a business
 * that could set its own product `active` past a review queue would be a
 * review queue with nothing in it. When `product.review_required` is on, the
 * API answers `pending` to a publish and the screen shows that — which is the
 * honest outcome rather than a button that appears not to have worked.
 */
export async function setProductStatusAction(
  _previous: ActionResult<{ status: string }> | undefined,
  form: FormData,
): Promise<ActionResult<{ status: string }>> {
  const businessId = String(form.get('businessId') ?? '');
  const productId = String(form.get('productId') ?? '');
  const status = String(form.get('status') ?? '');
  const allowed = await authorise(form, businessId, MANAGE);
  if (!allowed.ok) return allowed;

  if (!['draft', 'active', 'archived'].includes(status)) {
    return failure('That is not a status a business can set.', { code: 'validation_failed' });
  }

  try {
    const updated = await apiFetch<{ status: string }>({
      method: 'PUT',
      path: `/businesses/${encodeURIComponent(businessId)}/products/${encodeURIComponent(productId)}/status`,
      body: { status },
      accessToken: allowed.auth.token,
      forward: await forwardedFromHeaders(),
    });

    revalidatePath(businessPath(businessId, 'products'));
    revalidatePath(businessPath(businessId, `products/${productId}`));
    // The status the API *settled on*, which is not always the one asked for:
    // a publish under `product.review_required` lands at `pending`.
    return success({ status: updated.status });
  } catch (error) {
    return apiFailureWithDetails(error);
  }
}

/**
 * Buy or release a masonry placement (`masonry.featured.buy`).
 *
 * The two directions are two routes with two postures — see the header. A 403
 * from the feature route is the upgrade prompt and reaches the screen as
 * `code: 'forbidden'` with the API's own `upgradePath` in the envelope.
 */
export async function setProductFeaturedAction(
  _previous: ActionResult<{ featured: boolean }> | undefined,
  form: FormData,
): Promise<ActionResult<{ featured: boolean }>> {
  const businessId = String(form.get('businessId') ?? '');
  const productId = String(form.get('productId') ?? '');
  const featured = String(form.get('featured') ?? '') === 'true';
  const allowed = await authorise(form, businessId, MANAGE);
  if (!allowed.ok) return allowed;

  const path = `/businesses/${encodeURIComponent(businessId)}/products/${encodeURIComponent(productId)}/featured`;

  try {
    await apiFetch({
      method: featured ? 'PUT' : 'DELETE',
      path,
      accessToken: allowed.auth.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    return apiFailure(error);
  }

  revalidatePath(businessPath(businessId, 'products'));
  revalidatePath(businessPath(businessId, `products/${productId}`));
  return success({ featured });
}

/**
 * Archive a product. Nothing is deleted.
 *
 * An event's Theme, a gift and a wishlist all point at the row, so the API
 * archives rather than removes — and the screen says "archive" rather than
 * "delete", because a button that says delete and does not is worse than one
 * that says what it does.
 */
export async function archiveProductAction(form: FormData): Promise<void> {
  const businessId = String(form.get('businessId') ?? '');
  const productId = String(form.get('productId') ?? '');
  const allowed = await authorise(form, businessId, MANAGE);
  if (!allowed.ok) return;

  try {
    await apiFetch({
      method: 'DELETE',
      path: `/businesses/${encodeURIComponent(businessId)}/products/${encodeURIComponent(productId)}`,
      accessToken: allowed.auth.token,
      forward: await forwardedFromHeaders(),
    });
  } catch {
    // The list re-reads below either way; a failure shows as the product still
    // being there, which is the truth.
  }

  revalidatePath(businessPath(businessId, 'products'));
}
