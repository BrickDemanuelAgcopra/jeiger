'use server';

/**
 * The two affiliate sections' writes (TASK-106p · `MON-4`; P106c's routes,
 * first called here).
 *
 * Each action runs `authorise` with the permission **its route asks** — same
 * origin, CSRF, a session, and the permission at this business, re-read from
 * `/me/businesses` — and the API asks the same question under `RolesGuard`
 * (PRD §12 q1114): applying on `permission.billing.manage`, making and
 * disabling links on `permission.marketing.manage`.
 *
 * ## A refusal carries its code, and the screen words it
 *
 * `AffiliateRejectedError` answers `{ message, reason }`; `switched_off`
 * arrives as `can()`'s `flag`, a 400/404 with the reason in the body. The
 * failure keeps it as `code`, so the form words it from
 * `affiliate.refusals.*` and keeps the API's own sentence for a code it has
 * no wording for.
 *
 * ## Success navigates
 *
 * Every write `redirect()`s with a closed-list `?done=` (`AFFILIATE_OUTCOMES`)
 * after `revalidatePath` — the page re-reads the standing and the list.
 */

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { AFFILIATE_TARGET_KINDS, type AffiliateTargetKind } from '@jeiger/contracts';
import { z } from 'zod';

import { failure, type ActionResult } from '@/actions/action-result';
import { authorise } from '@/actions/guard';
import {
  AFFILIATE_LINKS_PERMISSION,
  AFFILIATE_PROGRAM_PERMISSION,
  affiliateLinksPath,
  affiliateProgramPath,
  parseApplicationForm,
  parseLabel,
  type AffiliateOutcome,
} from '@/lib/affiliate-view';
import { adsRefused as refused } from '@/lib/server/ads-refusal';
import { apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';

const IdSchema = z.uuid();

const base = (businessId: string): string => `/businesses/${encodeURIComponent(businessId)}`;

function field(form: FormData, name: string): string {
  return String(form.get(name) ?? '').trim();
}

function landed(path: string, outcome: AffiliateOutcome): never {
  redirect(`${path}?done=${outcome}`);
}

function revalidateAffiliate(businessId: string): void {
  revalidatePath(affiliateProgramPath(businessId));
  revalidatePath(affiliateLinksPath(businessId));
}

const NOT_FOUND = 'That could not be found. Reload the page.';

function businessOf(form: FormData): string | undefined {
  const businessId = field(form, 'businessId');
  return IdSchema.safeParse(businessId).success ? businessId : undefined;
}

/** Ask to become an affiliate partner; an administrator activates it. */
export async function applyForAffiliate(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const businessId = businessOf(form);
  if (businessId === undefined) return failure(NOT_FOUND, { code: 'not_found' });
  const allowed = await authorise(form, businessId, AFFILIATE_PROGRAM_PERMISSION);
  if (!allowed.ok) return allowed;
  const application = parseApplicationForm(form);
  if (!application.ok) return application;

  try {
    await apiFetch<unknown>({
      method: 'POST',
      path: `${base(businessId)}/affiliate`,
      body: application.data,
      accessToken: allowed.auth.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    return refused(error);
  }

  revalidateAffiliate(businessId);
  landed(affiliateProgramPath(businessId), 'applied');
}

/** Make a link to another business's product or venue. */
export async function createAffiliateLink(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const businessId = businessOf(form);
  const targetId = field(form, 'targetId');
  const targetKind = field(form, 'targetKind');
  if (
    businessId === undefined ||
    !IdSchema.safeParse(targetId).success ||
    !(AFFILIATE_TARGET_KINDS as readonly string[]).includes(targetKind)
  ) {
    return failure(NOT_FOUND, { code: 'not_found' });
  }
  const allowed = await authorise(form, businessId, AFFILIATE_LINKS_PERMISSION);
  if (!allowed.ok) return allowed;
  const label = parseLabel(form.get('label'));
  if (!label.ok) return label;

  try {
    await apiFetch<unknown>({
      method: 'POST',
      path: `${base(businessId)}/affiliate-links`,
      body: { targetKind: targetKind as AffiliateTargetKind, targetId, label: label.data },
      accessToken: allowed.auth.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    return refused(error);
  }

  revalidateAffiliate(businessId);
  landed(affiliateLinksPath(businessId), 'linked');
}

/** Disable one of this business's links. Never gated, and never undone. */
export async function disableAffiliateLink(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const businessId = businessOf(form);
  const linkId = field(form, 'linkId');
  if (businessId === undefined || !IdSchema.safeParse(linkId).success) {
    return failure(NOT_FOUND, { code: 'not_found' });
  }
  const allowed = await authorise(form, businessId, AFFILIATE_LINKS_PERMISSION);
  if (!allowed.ok) return allowed;

  try {
    await apiFetch<unknown>({
      method: 'POST',
      path: `${base(businessId)}/affiliate-links/${encodeURIComponent(linkId)}/disable`,
      body: {},
      accessToken: allowed.auth.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    return refused(error);
  }

  revalidateAffiliate(businessId);
  landed(affiliateLinksPath(businessId), 'disabled');
}
