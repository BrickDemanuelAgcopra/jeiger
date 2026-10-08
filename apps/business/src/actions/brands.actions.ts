'use server';

/**
 * The White-label brands section's writes (TASK-107f · `MON-4`; P107a's
 * `/businesses/:id/brands/:brandId/{domains,settings,features}`, first called
 * here).
 *
 * Every action runs `authorise` with `permission.brand.manage` — same origin,
 * CSRF, a session, and the permission at this business, re-read from
 * `/me/businesses` — which is what each route asks (PRD §12 q1174). The brand
 * is the one in the form, but the API answers `not_found` for any brand this
 * business does not operate (ADR-011 §6), so the form cannot reach another's.
 *
 * Each box is read with the same contracts rule its page checked before
 * sending (`parseDomainForm`, `parseThemeForm`, `parseFeatureForm`). A refusal
 * keeps the module's `reason` as its code, worded by `brands.refusals.*` on
 * the form; success redirects to the brand with a closed-list `?done=` after
 * `revalidatePath` (the P85e rule).
 */

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { BrandDomainSchema, BrandFeatureSetSchema, BrandSettingsSchema } from '@jeiger/contracts';

import { failure, type ActionResult } from '@/actions/action-result';
import { authorise } from '@/actions/guard';
import {
  BRANDS_PERMISSION,
  THEME_FIELDS,
  brandPath,
  brandsPath,
  isId,
  isThemeSetting,
  parseDomainForm,
  parseFeatureForm,
  parseThemeForm,
  type BrandOutcome,
} from '@/lib/brands-view';
import { adsRefused as refused } from '@/lib/server/ads-refusal';
import { apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';

type Result = Promise<ActionResult<never>>;

const NOT_FOUND = 'That could not be found. Reload the page.';

const api = (businessId: string, brandId: string): string =>
  `/businesses/${encodeURIComponent(businessId)}/brands/${encodeURIComponent(brandId)}`;

function field(form: FormData, name: string): string {
  return String(form.get(name) ?? '').trim();
}

function ids(form: FormData): { readonly businessId: string; readonly brandId: string } | null {
  const businessId = field(form, 'businessId');
  const brandId = field(form, 'brandId');
  return isId(businessId) && isId(brandId) ? { businessId, brandId } : null;
}

function landed(businessId: string, brandId: string, outcome: BrandOutcome): never {
  revalidatePath(brandsPath(businessId));
  revalidatePath(brandPath(businessId, brandId));
  redirect(`${brandPath(businessId, brandId)}?done=${outcome}`);
}

/** Claim a hostname; it is `pending` until its TXT record is seen. */
export async function claimBrandDomain(
  _previous: ActionResult<never> | undefined,
  form: FormData,
): Result {
  const at = ids(form);
  if (at === null) return failure(NOT_FOUND, { code: 'not_found' });
  const domain = parseDomainForm(form);
  if (!domain.ok) return domain;
  const allowed = await authorise(form, at.businessId, BRANDS_PERMISSION);
  if (!allowed.ok) return allowed;

  try {
    BrandDomainSchema.parse(
      await apiFetch<unknown>({
        method: 'POST',
        path: `${api(at.businessId, at.brandId)}/domains`,
        body: domain.data,
        accessToken: allowed.auth.token,
        forward: await forwardedFromHeaders(),
      }),
    );
  } catch (error) {
    return refused(error);
  }
  return landed(at.businessId, at.brandId, 'domain_claimed');
}

/** Look the TXT challenge up; the domain is verified when it is there. */
export async function verifyBrandDomain(
  _previous: ActionResult<never> | undefined,
  form: FormData,
): Result {
  const at = ids(form);
  const domainId = field(form, 'domainId');
  if (at === null || !isId(domainId)) return failure(NOT_FOUND, { code: 'not_found' });
  const allowed = await authorise(form, at.businessId, BRANDS_PERMISSION);
  if (!allowed.ok) return allowed;

  try {
    BrandDomainSchema.parse(
      await apiFetch<unknown>({
        method: 'POST',
        path: `${api(at.businessId, at.brandId)}/domains/${encodeURIComponent(domainId)}/verify`,
        body: {},
        accessToken: allowed.auth.token,
        forward: await forwardedFromHeaders(),
      }),
    );
  } catch (error) {
    return refused(error);
  }
  return landed(at.businessId, at.brandId, 'domain_verified');
}

/** Give a hostname up; it stops answering as the brand at once. */
export async function removeBrandDomain(
  _previous: ActionResult<never> | undefined,
  form: FormData,
): Result {
  const at = ids(form);
  const domainId = field(form, 'domainId');
  if (at === null || !isId(domainId)) return failure(NOT_FOUND, { code: 'not_found' });
  const allowed = await authorise(form, at.businessId, BRANDS_PERMISSION);
  if (!allowed.ok) return allowed;

  try {
    await apiFetch<unknown>({
      method: 'DELETE',
      path: `${api(at.businessId, at.brandId)}/domains/${encodeURIComponent(domainId)}`,
      accessToken: allowed.auth.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    return refused(error);
  }
  return landed(at.businessId, at.brandId, 'domain_removed');
}

/** Set one theme setting, read by its key's own catalogue schema first. */
export async function saveBrandSetting(
  _previous: ActionResult<never> | undefined,
  form: FormData,
): Result {
  const at = ids(form);
  if (at === null) return failure(NOT_FOUND, { code: 'not_found' });
  const setting = parseThemeForm(form);
  if (!setting.ok) return setting;
  const allowed = await authorise(form, at.businessId, BRANDS_PERMISSION);
  if (!allowed.ok) return allowed;

  try {
    BrandSettingsSchema.parse(
      await apiFetch<unknown>({
        method: 'PUT',
        path: `${api(at.businessId, at.brandId)}/settings/${encodeURIComponent(setting.data.key)}`,
        body: { value: setting.data.value },
        accessToken: allowed.auth.token,
        forward: await forwardedFromHeaders(),
      }),
    );
  } catch (error) {
    return refused(error);
  }
  return landed(at.businessId, at.brandId, 'setting_saved');
}

/** Put one theme setting back to JEIGER's. */
export async function resetBrandSetting(
  _previous: ActionResult<never> | undefined,
  form: FormData,
): Result {
  const at = ids(form);
  if (at === null) return failure(NOT_FOUND, { code: 'not_found' });
  const key = field(form, THEME_FIELDS.key);
  if (!isThemeSetting(key)) {
    return failure('That is not a theme setting.', { code: 'not_operator_setting' });
  }
  const allowed = await authorise(form, at.businessId, BRANDS_PERMISSION);
  if (!allowed.ok) return allowed;

  try {
    BrandSettingsSchema.parse(
      await apiFetch<unknown>({
        method: 'DELETE',
        path: `${api(at.businessId, at.brandId)}/settings/${encodeURIComponent(key)}`,
        accessToken: allowed.auth.token,
        forward: await forwardedFromHeaders(),
      }),
    );
  } catch (error) {
    return refused(error);
  }
  return landed(at.businessId, at.brandId, 'setting_reset');
}

/** Replace the features switched off on the storefront: the ticked boxes, whole. */
export async function saveBrandFeatures(
  _previous: ActionResult<never> | undefined,
  form: FormData,
): Result {
  const at = ids(form);
  if (at === null) return failure(NOT_FOUND, { code: 'not_found' });
  const features = parseFeatureForm(form);
  if (!features.ok) return features;
  const allowed = await authorise(form, at.businessId, BRANDS_PERMISSION);
  if (!allowed.ok) return allowed;

  try {
    BrandFeatureSetSchema.parse(
      await apiFetch<unknown>({
        method: 'PUT',
        path: `${api(at.businessId, at.brandId)}/features`,
        body: features.data,
        accessToken: allowed.auth.token,
        forward: await forwardedFromHeaders(),
      }),
    );
  } catch (error) {
    return refused(error);
  }
  return landed(at.businessId, at.brandId, 'features_saved');
}
