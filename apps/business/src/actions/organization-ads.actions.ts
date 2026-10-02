'use server';

/**
 * An organization's advertising writes that a listing has no twin of (P101i ·
 * `ADS-3` over P101c): accepting an offered contract, and drafting or editing
 * a contract-priced campaign — and (P101k, over P101d) its Conversion API keys
 * and a campaign's tracking numbers. Moving a campaign and paying a failed invoice
 * are the listing's actions over an owner (`ads.actions.ts`, `AdsOwner`).
 *
 * Each names the permission its route asks **at the organization in the
 * form** and re-reads `/me/organizations` first (`authoriseOrganization`).
 * Both are `@Requires('enterprise.ads')`, so a 403 is worded by its step —
 * flag, then plan — and names no plan (P87b). Both redirect with a closed-list
 * `?done=` to the page that shows the result (P83d).
 */

import { refresh, revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import {
  AdCampaignSchema,
  AdContractSchema,
  AdConversionKeyCreatedSchema,
  AdTrackingNumberSchema,
  IdSchema,
} from '@jeiger/contracts';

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

/* ------------------------------------------- P101k: offline attribution */

/** What creating a key answers, for the one render that may show it. */
export interface ConversionKeyShown {
  readonly keyId: string;
  readonly secret: string;
}

/**
 * The attribution writes' own refusals: a 503 from the API carries neither its
 * message nor its reason (the envelope strips both, q680), so it is worded by
 * its status — no telephony provider is configured, nothing was bought.
 */
function attributionRefusalOf(error: unknown): ActionFailure {
  if (error instanceof ApiError && error.status === 503) {
    return failure(
      'No telephony provider is configured here, so no number was bought and nothing was charged.',
      { code: 'unconfigured' },
    );
  }
  return refusalOf(error);
}

/**
 * Create a Conversion API key (`permission.marketing.manage` here,
 * `@Requires('enterprise.ads')`; the service asks `ads_offline_attribution`).
 * Its secret is in this answer and never again, so it is **returned** for the
 * form to render once and the list refreshed under it.
 */
export async function createConversionKeyAction(
  _previous: ActionResult<ConversionKeyShown> | undefined,
  form: FormData,
): Promise<ActionResult<ConversionKeyShown>> {
  const organizationId = idOf(form, 'organizationId');
  if (organizationId === null) {
    return failure('That organization could not be found.', { code: 'not_found' });
  }
  const allowed = await authoriseOrganization(form, organizationId, ADS_MARKETING);
  if (!allowed.ok) return allowed;

  let shown: ConversionKeyShown;
  try {
    const created = AdConversionKeyCreatedSchema.parse(
      await apiFetch<unknown>({
        method: 'POST',
        path: `${adsApiBase(organizationAds(organizationId))}/conversion-keys`,
        body: {},
        accessToken: allowed.token,
        forward: await forwardedFromHeaders(),
      }),
    );
    shown = { keyId: created.key.id, secret: created.secret };
  } catch (error) {
    return attributionRefusalOf(error);
  }

  revalidatePath(adsConsolePath(organizationAds(organizationId), 'attribution'));
  refresh();
  return { ok: true, data: shown };
}

/** Revoke a key — never gated: stopping something must not depend on a plan. */
export async function revokeConversionKeyAction(
  _previous: ActionResult<never> | undefined,
  form: FormData,
): Promise<ActionResult<never>> {
  const organizationId = idOf(form, 'organizationId');
  const keyId = idOf(form, 'keyId');
  if (organizationId === null || keyId === null) {
    return failure('That key could not be found.', { code: 'not_found' });
  }
  const allowed = await authoriseOrganization(form, organizationId, ADS_MARKETING);
  if (!allowed.ok) return allowed;

  const owner = organizationAds(organizationId);
  try {
    await apiFetch<unknown>({
      method: 'POST',
      path: `${adsApiBase(owner)}/conversion-keys/${encodeURIComponent(keyId)}/revoke`,
      body: {},
      accessToken: allowed.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    return attributionRefusalOf(error);
  }

  revalidatePath(adsConsolePath(owner, 'attribution'));
  redirect(`${adsConsolePath(owner, 'attribution')}?done=key_revoked`);
}

/** Buy a tracking number for the campaign at one of its locations (`@Requires('enterprise.ads')`). */
export async function provisionTrackingNumberAction(
  _previous: ActionResult<never> | undefined,
  form: FormData,
): Promise<ActionResult<never>> {
  const organizationId = idOf(form, 'organizationId');
  const campaignId = idOf(form, 'campaignId');
  if (organizationId === null || campaignId === null) {
    return failure('That campaign could not be found.', { code: 'not_found' });
  }
  const businessId = idOf(form, 'businessId');
  if (businessId === null) {
    return failure('Choose the location whose phone it rings.', {
      code: 'validation_failed',
      fieldErrors: [{ path: 'businessId', code: 'required', message: 'Required.' }],
    });
  }
  const allowed = await authoriseOrganization(form, organizationId, ADS_MARKETING);
  if (!allowed.ok) return allowed;

  const owner = organizationAds(organizationId);
  try {
    AdTrackingNumberSchema.parse(
      await apiFetch<unknown>({
        method: 'POST',
        path: `${adsApiBase(owner)}/campaigns/${encodeURIComponent(campaignId)}/tracking-numbers`,
        body: { businessId },
        accessToken: allowed.token,
        forward: await forwardedFromHeaders(),
      }),
    );
  } catch (error) {
    return attributionRefusalOf(error);
  }

  revalidatePath(adsCampaignConsolePath(owner, campaignId));
  redirect(`${adsCampaignConsolePath(owner, campaignId)}?done=number_added`);
}

/** Release a number — never gated; a released number answers nobody. */
export async function releaseTrackingNumberAction(
  _previous: ActionResult<never> | undefined,
  form: FormData,
): Promise<ActionResult<never>> {
  const organizationId = idOf(form, 'organizationId');
  const campaignId = idOf(form, 'campaignId');
  const numberId = idOf(form, 'numberId');
  if (organizationId === null || campaignId === null || numberId === null) {
    return failure('That number could not be found.', { code: 'not_found' });
  }
  const allowed = await authoriseOrganization(form, organizationId, ADS_MARKETING);
  if (!allowed.ok) return allowed;

  const owner = organizationAds(organizationId);
  try {
    AdTrackingNumberSchema.parse(
      await apiFetch<unknown>({
        method: 'POST',
        path: `${adsApiBase(owner)}/tracking-numbers/${encodeURIComponent(numberId)}/release`,
        body: {},
        accessToken: allowed.token,
        forward: await forwardedFromHeaders(),
      }),
    );
  } catch (error) {
    return attributionRefusalOf(error);
  }

  revalidatePath(adsCampaignConsolePath(owner, campaignId));
  redirect(`${adsCampaignConsolePath(owner, campaignId)}?done=number_released`);
}
