'use server';

/**
 * An organization's advertising writes that a listing has no twin of (P101i ·
 * `ADS-3` over P101c): accepting an offered contract, and drafting or editing
 * a contract-priced campaign. Moving a campaign and paying a failed invoice
 * are the listing's actions over an owner (`ads.actions.ts`, `AdsOwner`).
 *
 * Each names the permission its route asks **at the organization in the
 * form** and re-reads `/me/organizations` first (`authoriseOrganization`).
 * Both are `@Requires('enterprise.ads')`, so a 403 is worded by its step —
 * flag, then plan — and names no plan (P87b). Both redirect with a closed-list
 * `?done=` to the page that shows the result (P83d).
 */

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { AdCampaignSchema, AdContractSchema, IdSchema } from '@jeiger/contracts';

import { failure, fromZod, type ActionFailure, type ActionResult } from '@/actions/action-result';
import { authoriseOrganization } from '@/actions/guard';
import {
  ADS_BILLING,
  ADS_MARKETING,
  adsApiBase,
  adsCampaignConsolePath,
  adsConsolePath,
  organizationAds,
} from '@/lib/ads-owner';
import { CAMPAIGN_FORM_FIELDS, parseEnterpriseCampaignForm } from '@/lib/organization-ads';
import { adsRefused } from '@/lib/server/ads-refusal';
import { ApiError, apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';

function text(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === 'string' ? value.trim() : '';
}

function idOf(form: FormData, name: string): string | null {
  const parsed = IdSchema.safeParse(text(form, name));
  return parsed.success ? parsed.data : null;
}

/** `@Requires('enterprise.ads')` worded by its step; the shared reader for everything else. */
function refusalOf(error: unknown): ActionFailure {
  if (error instanceof ApiError && error.denyReason === 'flag') {
    return failure('Enterprise advertising is not available yet.', { code: 'flag' });
  }
  if (error instanceof ApiError && error.denyReason === 'plan') {
    return failure(
      'Your account’s plan does not include enterprise advertising. It needs a plan that grants it.',
      { code: 'plan' },
    );
  }
  return adsRefused(error);
}

function revalidateOrganizationAds(organizationId: string): void {
  const owner = organizationAds(organizationId);
  for (const segment of ['', 'new', 'contracts', 'invoices']) {
    revalidatePath(adsConsolePath(owner, segment));
  }
}

/**
 * Accept an offered contract (`permission.billing.manage` here). The caller
 * becomes its billing member: every invoice under it is charged to their
 * saved card when it falls due, so without one the API refuses `no_billing`.
 */
export async function acceptAdContractAction(
  _previous: ActionResult<never> | undefined,
  form: FormData,
): Promise<ActionResult<never>> {
  const organizationId = idOf(form, 'organizationId');
  const contractId = idOf(form, 'contractId');
  if (organizationId === null || contractId === null) {
    return failure('That contract could not be found.', { code: 'not_found' });
  }
  const allowed = await authoriseOrganization(form, organizationId, ADS_BILLING);
  if (!allowed.ok) return allowed;

  const owner = organizationAds(organizationId);
  try {
    AdContractSchema.parse(
      await apiFetch<unknown>({
        method: 'POST',
        path: `${adsApiBase(owner)}/contracts/${encodeURIComponent(contractId)}/accept`,
        body: {},
        accessToken: allowed.token,
        forward: await forwardedFromHeaders(),
      }),
    );
  } catch (error) {
    return refusalOf(error);
  }

  revalidateOrganizationAds(organizationId);
  redirect(`${adsConsolePath(owner, 'contracts')}?done=accepted`);
}

/**
 * Draft a campaign, or save a draft or rejected one (`permission.marketing.manage`
 * here). `PUT` takes the whole write, so the form posts every field it drew.
 */
export async function saveEnterpriseCampaignAction(
  _previous: ActionResult<never> | undefined,
  form: FormData,
): Promise<ActionResult<never>> {
  const organizationId = idOf(form, 'organizationId');
  if (organizationId === null) {
    return failure('That organization could not be found.', { code: 'not_found' });
  }
  const raw = text(form, CAMPAIGN_FORM_FIELDS.campaignId);
  const campaignId = raw.length === 0 ? null : idOf(form, CAMPAIGN_FORM_FIELDS.campaignId);
  if (raw.length > 0 && campaignId === null) {
    return failure('That campaign could not be found.', { code: 'not_found' });
  }

  const parsed = parseEnterpriseCampaignForm(form, organizationId);
  if (!parsed.ok) return fromZod(parsed.error, 'Check the highlighted fields.');

  const allowed = await authoriseOrganization(form, organizationId, ADS_MARKETING);
  if (!allowed.ok) return allowed;

  const owner = organizationAds(organizationId);
  let savedId: string;
  try {
    const saved = AdCampaignSchema.parse(
      await apiFetch<unknown>({
        method: campaignId === null ? 'POST' : 'PUT',
        path:
          campaignId === null
            ? `${adsApiBase(owner)}/campaigns`
            : `${adsApiBase(owner)}/campaigns/${encodeURIComponent(campaignId)}`,
        body: parsed.data,
        accessToken: allowed.token,
        forward: await forwardedFromHeaders(),
      }),
    );
    savedId = saved.id;
  } catch (error) {
    return refusalOf(error);
  }

  revalidateOrganizationAds(organizationId);
  revalidatePath(adsCampaignConsolePath(owner, savedId));
  redirect(`${adsCampaignConsolePath(owner, savedId)}?done=saved`);
}
