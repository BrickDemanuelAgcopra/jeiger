'use server';

/**
 * Advertising ▸ Boosts/Spotlights — the promotion-package writes (`ADS-2`,
 * `EVT-10`; feature map §26, §39, §40; P87e · TASK-087e; ADR-087, ADR-106).
 *
 * Two verbs, and they are the API's: **create** a package and **save** one.
 * There is no delete — `ad_campaigns.package_id` names a purchase somebody
 * made, and a package taken off sale (`active: false`) stops being sold while
 * every boost bought from it keeps the price and duration it was sold at.
 *
 * Both are `permission.ad.manage`; the screen around them reads with
 * `permission.ad.read`, so the Read-only Auditor sees the catalogue and none
 * of these forms. The API writes the `admin_audit` row in the same
 * transaction.
 *
 * ## Why these exist at all, ahead of the rest of Advertising
 *
 * `ad_packages` ships **empty** and nothing else in any app writes one. Until
 * this console, `EVT-10`'s Event Boost had no package to be bought and was
 * therefore unreachable from any browser — a feature nobody can turn on is a
 * feature nobody has (P86c). The rest of §40's Advertising section stays
 * TASK-095's (built at P95).
 */

import { revalidatePath } from 'next/cache';
import { AdPackageWriteSchema, type AdPackage } from '@jeiger/contracts';

import { failure, fromZod, success, type ActionResult } from '@/actions/action-result';
import { authorise } from '@/actions/guard';
import { parseAdPriceLines } from '@/lib/ad-packages';
import { ApiError, apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';

const BOOSTS_PATH = '/advertising/boosts-spotlights';

export interface PackageWriteResult {
  readonly id: string;
  readonly code: string;
}

/** `POST /admin/ads/packages` — a new package, shipped off sale unless ticked. */
export async function createAdPackageAction(
  _previous: ActionResult<PackageWriteResult> | undefined,
  form: FormData,
): Promise<ActionResult<PackageWriteResult>> {
  return write(form, null);
}

/** `PUT /admin/ads/packages/:id` — its terms and its whole price list, replaced. */
export async function saveAdPackageAction(
  _previous: ActionResult<PackageWriteResult> | undefined,
  form: FormData,
): Promise<ActionResult<PackageWriteResult>> {
  const id = String(form.get('id') ?? '').trim();
  if (id.length === 0) return failure('That package could not be identified.');
  return write(form, id);
}

async function write(
  form: FormData,
  packageId: string | null,
): Promise<ActionResult<PackageWriteResult>> {
  const guard = await authorise(form, 'permission.ad.manage');
  if (!guard.ok) return guard;

  const lines = parseAdPriceLines(String(form.get('prices') ?? ''));
  if (!lines.ok) {
    return failure('Those prices could not be read.', {
      fieldErrors: lines.errors.map((error) => ({
        path: 'prices',
        code: 'invalid_line',
        message: error.message,
      })),
      code: 'validation_failed',
    });
  }

  const description = text(form, 'description');
  const parsed = AdPackageWriteSchema.safeParse({
    code: text(form, 'code') ?? '',
    kind: form.get('kind'),
    name: text(form, 'name') ?? '',
    description: description ?? null,
    durationDays: Number(text(form, 'durationDays') ?? ''),
    active: form.get('active') === 'on',
    prices: lines.prices,
  });
  if (!parsed.success) return fromZod(parsed.error, 'That package could not be saved.');

  try {
    const saved = await apiFetch<AdPackage>({
      method: packageId === null ? 'POST' : 'PUT',
      path:
        packageId === null
          ? '/admin/ads/packages'
          : `/admin/ads/packages/${encodeURIComponent(packageId)}`,
      body: parsed.data,
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });
    revalidatePath(BOOSTS_PATH);
    return success({ id: saved.id, code: saved.code });
  } catch (error) {
    return apiFailure(error, 'That package could not be saved.');
  }
}

function text(form: FormData, name: string): string | undefined {
  const value = form.get(name);
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length === 0 ? undefined : trimmed;
}

function apiFailure(error: unknown, fallback: string): ActionResult<never> {
  if (error instanceof ApiError) {
    return failure(error.envelope.message, { fieldErrors: error.fieldErrors, code: error.code });
  }
  return failure(fallback);
}
