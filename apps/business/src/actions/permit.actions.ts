'use server';

/**
 * Filing and withdrawing permits — TASK-295 (`BIZ-12` D, PDD §8.15 D).
 *
 * ## Two levels, two permissions, the API's split
 *
 * A **seller permit** (FDA LTO, Mayor's permit) is filed on the business under
 * `permission.business.edit`; a **product certification** (FDA CPR / CPN, NMIS,
 * DTI PS/ICC, NTC) on the product under `permission.product.manage`. The form
 * names its level and the guard asks the permission that level's route asks.
 *
 * ## Proofs are media ids, uploaded first
 *
 * `POST /api/media` with owner type `permit` and the business's id: the
 * pipeline read the magic bytes and stripped EXIF, and the file is private —
 * this team and the reviewers see it through a signed URL, a shopper never.
 *
 * A filing lands `reviewing`. A refusal (wrong level, a kind the type does not
 * list, a proof that is not this business's) comes back with field errors at
 * the API's paths, which the form puts under each box.
 */

import { revalidatePath } from 'next/cache';

import { failure, fromZod, success, type ActionResult } from '@/actions/action-result';
import { authorise } from '@/actions/guard';
import { permitFileOf, permitLevelOfForm } from '@/lib/permit-form';
import { businessPath } from '@/lib/routes';
import { apiFetch } from '@/lib/server/api-client';
import { apiFailureWithDetails } from '@/lib/server/api-failure';
import { forwardedFromHeaders } from '@/lib/server/bff';

const EDIT = 'permission.business.edit';
const MANAGE = 'permission.product.manage';

function base(businessId: string, productId: string | undefined): string {
  const business = `/businesses/${encodeURIComponent(businessId)}`;
  return productId === undefined
    ? `${business}/permits`
    : `${business}/products/${encodeURIComponent(productId)}/permits`;
}

function revalidate(businessId: string, productId: string | undefined): void {
  revalidatePath(businessPath(businessId, 'permits'));
  if (productId !== undefined) revalidatePath(businessPath(businessId, `products/${productId}`));
}

export async function filePermitAction(
  _previous: ActionResult<{ permitId: string }> | undefined,
  form: FormData,
): Promise<ActionResult<{ permitId: string }>> {
  const businessId = String(form.get('businessId') ?? '');
  const level = permitLevelOfForm(form);
  if (level === undefined)
    return failure('That permit could not be filed.', { code: 'validation_failed' });
  const productId = level === 'product' ? String(form.get('productId') ?? '') : undefined;
  const allowed = await authorise(form, businessId, level === 'business' ? EDIT : MANAGE);
  if (!allowed.ok) return allowed;

  const parsed = permitFileOf(form);
  if (!parsed.success)
    return fromZod(parsed.error, 'Check the permit’s number, expiry date and proof files.');

  try {
    const filed = await apiFetch<{ id: string }>({
      method: 'POST',
      path: base(businessId, productId),
      body: parsed.data,
      accessToken: allowed.auth.token,
      forward: await forwardedFromHeaders(),
    });
    revalidate(businessId, productId);
    return success({ permitId: filed.id });
  } catch (error) {
    return apiFailureWithDetails(error);
  }
}

export async function withdrawPermitAction(
  _previous: ActionResult<{ unpublished: number }> | undefined,
  form: FormData,
): Promise<ActionResult<{ unpublished: number }>> {
  const businessId = String(form.get('businessId') ?? '');
  const permitId = String(form.get('permitId') ?? '');
  const level = permitLevelOfForm(form);
  if (level === undefined)
    return failure('That permit could not be withdrawn.', { code: 'validation_failed' });
  const productId = level === 'product' ? String(form.get('productId') ?? '') : undefined;
  const allowed = await authorise(form, businessId, level === 'business' ? EDIT : MANAGE);
  if (!allowed.ok) return allowed;

  try {
    const answer = await apiFetch<{ unpublished: number }>({
      method: 'DELETE',
      path: `${base(businessId, productId)}/${encodeURIComponent(permitId)}`,
      accessToken: allowed.auth.token,
      forward: await forwardedFromHeaders(),
    });
    revalidate(businessId, productId);
    return success({ unpublished: answer.unpublished });
  } catch (error) {
    return apiFailureWithDetails(error);
  }
}
