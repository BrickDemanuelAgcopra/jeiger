'use server';

/**
 * An organization's advertising writes that a listing has no twin of (P101i ·
 * `ADS-3` over P101c): accepting an offered contract, and drafting or editing
 * a contract-priced campaign — and (P101k, over P101d) its Conversion API keys
 * and a campaign's tracking numbers, and (P101l, over P101g) its audiences and
 * a campaign's creative variants. Moving a campaign and paying a failed invoice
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
  AdAudienceSchema,
  AdAudienceWriteSchema,
  AdCampaignSchema,
  AdContractSchema,
  AdConversionKeyCreatedSchema,
  AdCreativeVariantSchema,
  AdTrackingNumberSchema,
  IdSchema,
} from '@jeiger/contracts';
import { z } from 'zod';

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
import { AUDIENCE_FIELD } from '@/lib/organization-audiences';
import { readLocationBudgetsForm } from '@/lib/organization-location-budgets';
import {
  VARIANT_FIELDS,
  VARIANT_MOVES,
  parseVariantForm,
  partnerSlugOf,
} from '@/lib/organization-creatives';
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

/* ------------------------------------------- P101l: audiences, creatives */

/**
 * The audience and creative writes' refusals: `@Requires` by step, and the
 * two switches the services ask (`audiences_unavailable`,
 * `creatives_unavailable` — a 404 with the module's own sentence).
 */
function engineRefusalOf(error: unknown): ActionFailure {
  // `refusalOf` keeps the module's own sentence and code for both switches.
  return refusalOf(error);
}

/**
 * Save an audience (`permission.marketing.manage` here,
 * `@Requires('enterprise.ads')`; the service asks `ads_audiences`). The
 * builder posts the whole write as one JSON field, parsed with the contracts
 * schema the API applies before anything is sent.
 */
export async function saveAudienceAction(
  _previous: ActionResult<never> | undefined,
  form: FormData,
): Promise<ActionResult<never>> {
  const organizationId = idOf(form, 'organizationId');
  if (organizationId === null) {
    return failure('That organization could not be found.', { code: 'not_found' });
  }
  const raw = text(form, 'audienceId');
  const audienceId = raw.length === 0 ? null : idOf(form, 'audienceId');
  if (raw.length > 0 && audienceId === null) {
    return failure('That audience could not be found.', { code: 'not_found' });
  }
  let body: unknown;
  try {
    body = JSON.parse(text(form, AUDIENCE_FIELD));
  } catch {
    return failure('Reload the page and try again.', { code: 'invalid' });
  }
  const parsed = AdAudienceWriteSchema.safeParse(body);
  if (!parsed.success) return fromZod(parsed.error, 'Check the highlighted rules.');

  const allowed = await authoriseOrganization(form, organizationId, ADS_MARKETING);
  if (!allowed.ok) return allowed;

  const owner = organizationAds(organizationId);
  try {
    AdAudienceSchema.parse(
      await apiFetch<unknown>({
        method: audienceId === null ? 'POST' : 'PUT',
        path:
          audienceId === null
            ? `${adsApiBase(owner)}/audiences`
            : `${adsApiBase(owner)}/audiences/${encodeURIComponent(audienceId)}`,
        body: parsed.data,
        accessToken: allowed.token,
        forward: await forwardedFromHeaders(),
      }),
    );
  } catch (error) {
    return engineRefusalOf(error);
  }

  revalidatePath(adsConsolePath(owner, 'audiences'));
  redirect(`${adsConsolePath(owner, 'audiences')}?done=audience_saved`);
}

/** Delete an audience — never gated; refused `audience_in_use` while a running campaign names it. */
export async function deleteAudienceAction(
  _previous: ActionResult<never> | undefined,
  form: FormData,
): Promise<ActionResult<never>> {
  const organizationId = idOf(form, 'organizationId');
  const audienceId = idOf(form, 'audienceId');
  if (organizationId === null || audienceId === null) {
    return failure('That audience could not be found.', { code: 'not_found' });
  }
  const allowed = await authoriseOrganization(form, organizationId, ADS_MARKETING);
  if (!allowed.ok) return allowed;

  const owner = organizationAds(organizationId);
  try {
    await apiFetch<unknown>({
      method: 'DELETE',
      path: `${adsApiBase(owner)}/audiences/${encodeURIComponent(audienceId)}`,
      accessToken: allowed.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    return engineRefusalOf(error);
  }

  revalidatePath(adsConsolePath(owner, 'audiences'));
  redirect(`${adsConsolePath(owner, 'audiences')}?done=audience_deleted`);
}

const PublicListingIdSchema = z.object({ id: IdSchema });

/**
 * A co-brand partner named by its listing's address, resolved through the
 * public read **as the actor**, so the listing's own visibility decides and
 * an unpublished one is "no such listing" (the P100f rule).
 */
async function partnerIdOf(
  form: FormData,
  token: string,
): Promise<{ readonly ok: true; readonly id: string | null } | ActionFailure> {
  if (text(form, VARIANT_FIELDS.kind) !== 'co_branded') return { ok: true, id: null };
  // An edit that leaves the box empty keeps the partner the variant already names.
  const typed = text(form, VARIANT_FIELDS.partner);
  const current = idOf(form, VARIANT_FIELDS.currentPartner);
  if (typed.length === 0 && current !== null) return { ok: true, id: current };
  const slug = partnerSlugOf(typed);
  const missing = failure('No published listing has that address.', {
    code: 'validation_failed',
    fieldErrors: [
      {
        path: VARIANT_FIELDS.partner,
        code: 'not_found',
        message: 'No published listing has that address.',
      },
    ],
  });
  if (slug === null) return missing;
  try {
    const listing = PublicListingIdSchema.parse(
      await apiFetch<unknown>({
        path: `/businesses/${encodeURIComponent(slug)}`,
        accessToken: token,
        forward: await forwardedFromHeaders(),
      }),
    );
    return { ok: true, id: listing.id };
  } catch {
    return missing;
  }
}

/**
 * Draft a variant, or change a draft, rejected or declined one (back to
 * draft) — `@Requires('enterprise.ads')`, `ads_creative_engine` in the service.
 */
export async function saveVariantAction(
  _previous: ActionResult<never> | undefined,
  form: FormData,
): Promise<ActionResult<never>> {
  const organizationId = idOf(form, 'organizationId');
  const campaignId = idOf(form, 'campaignId');
  if (organizationId === null || campaignId === null) {
    return failure('That campaign could not be found.', { code: 'not_found' });
  }
  const raw = text(form, VARIANT_FIELDS.variantId);
  const variantId = raw.length === 0 ? null : idOf(form, VARIANT_FIELDS.variantId);
  if (raw.length > 0 && variantId === null) {
    return failure('That variant could not be found.', { code: 'not_found' });
  }
  const allowed = await authoriseOrganization(form, organizationId, ADS_MARKETING);
  if (!allowed.ok) return allowed;
  const partner = await partnerIdOf(form, allowed.token);
  if (!partner.ok) return partner;
  const parsed = parseVariantForm(form, partner.id);
  if (!parsed.ok) return fromZod(parsed.error, 'Check the highlighted fields.');

  const owner = organizationAds(organizationId);
  const creatives = `${adsApiBase(owner)}/campaigns/${encodeURIComponent(campaignId)}/creatives`;
  let savedId: string;
  try {
    const saved = AdCreativeVariantSchema.parse(
      await apiFetch<unknown>({
        method: variantId === null ? 'POST' : 'PUT',
        path: variantId === null ? creatives : `${creatives}/${encodeURIComponent(variantId)}`,
        body: parsed.data,
        accessToken: allowed.token,
        forward: await forwardedFromHeaders(),
      }),
    );
    savedId = saved.id;
  } catch (error) {
    return engineRefusalOf(error);
  }

  const page = `${adsCampaignConsolePath(owner, campaignId)}/creatives/${encodeURIComponent(savedId)}`;
  revalidatePath(adsCampaignConsolePath(owner, campaignId));
  revalidatePath(page);
  redirect(`${page}?done=variant_saved`);
}

const VARIANT_MOVE_OUTCOME = {
  submit: 'variant_submitted',
  recall: 'variant_recalled',
  retire: 'variant_retired',
} as const;

/** Submit, recall or retire a variant — only submitting is gated. */
export async function moveVariantAction(
  _previous: ActionResult<never> | undefined,
  form: FormData,
): Promise<ActionResult<never>> {
  const organizationId = idOf(form, 'organizationId');
  const campaignId = idOf(form, 'campaignId');
  const variantId = idOf(form, VARIANT_FIELDS.variantId);
  if (organizationId === null || campaignId === null || variantId === null) {
    return failure('That variant could not be found.', { code: 'not_found' });
  }
  const move = VARIANT_MOVES.find((candidate) => candidate === text(form, 'move'));
  if (move === undefined) {
    return failure('That is not something a variant can do.', { code: 'invalid_transition' });
  }
  const allowed = await authoriseOrganization(form, organizationId, ADS_MARKETING);
  if (!allowed.ok) return allowed;

  const owner = organizationAds(organizationId);
  const page = `${adsCampaignConsolePath(owner, campaignId)}/creatives/${encodeURIComponent(variantId)}`;
  try {
    AdCreativeVariantSchema.parse(
      await apiFetch<unknown>({
        method: 'POST',
        path: `${adsApiBase(owner)}/campaigns/${encodeURIComponent(campaignId)}/creatives/${encodeURIComponent(variantId)}/${move}`,
        body: {},
        accessToken: allowed.token,
        forward: await forwardedFromHeaders(),
      }),
    );
  } catch (error) {
    return engineRefusalOf(error);
  }

  revalidatePath(adsCampaignConsolePath(owner, campaignId));
  revalidatePath(page);
  redirect(`${page}?done=${VARIANT_MOVE_OUTCOME[move]}`);
}

/**
 * TASK-335 · state a brand campaign's daily budget per location, the whole
 * list at once (`permission.marketing.manage` here, `@Requires('enterprise.ads')`).
 * An empty box removes that location's budget.
 */
export async function saveLocationBudgetsAction(
  _previous: ActionResult<{ saved: true }> | undefined,
  form: FormData,
): Promise<ActionResult<{ saved: true }>> {
  const organizationId = idOf(form, 'organizationId');
  const campaignId = idOf(form, 'campaignId');
  if (organizationId === null || campaignId === null) {
    return failure('That campaign could not be found.', { code: 'not_found' });
  }
  const read = readLocationBudgetsForm(form, text(form, 'currency'));
  if (!read.ok) {
    return failure(read.fieldErrors[0]?.message ?? 'Check the amounts.', {
      code: 'validation_failed',
      fieldErrors: read.fieldErrors,
    });
  }
  const allowed = await authoriseOrganization(form, organizationId, ADS_MARKETING);
  if (!allowed.ok) return allowed;

  const owner = organizationAds(organizationId);
  try {
    await apiFetch<unknown>({
      method: 'PUT',
      path: `${adsApiBase(owner)}/campaigns/${encodeURIComponent(campaignId)}/location-budgets`,
      body: { budgets: read.budgets },
      accessToken: allowed.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    return refusalOf(error);
  }
  revalidatePath(adsCampaignConsolePath(owner, campaignId));
  return { ok: true, data: { saved: true } };
}
