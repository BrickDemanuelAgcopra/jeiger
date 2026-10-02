'use server';

/**
 * A co-brand partner's answer (P101l · `ADS-3` over P101g's
 * `/businesses/:businessId/ads/co-branding/:variantId/{approve,decline,withdraw}`;
 * ADR-145 §3). A co-branded creative puts this listing's name beside an
 * organization's brand, so its own marketing member decides —
 * `permission.marketing.manage` at the listing, re-read from
 * `/me/businesses` first. No plan is asked of the partner; the API asks
 * `ads_creative_engine` before an approval only, so declining and withdrawing
 * consent never depend on a switch.
 *
 * A decision the page no longer offers (the organization recalled it, or it
 * moved on) is refused here before the API is asked; success redirects to the
 * queue with a closed-list `?done=`.
 */

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { AD_CREATIVE_VARIANT_STATUSES, AdCreativeVariantSchema, IdSchema } from '@jeiger/contracts';

import { failure, type ActionResult } from '@/actions/action-result';
import { authorise } from '@/actions/guard';
import { ADS_MARKETING, adsConsolePath, businessAds } from '@/lib/ads-owner';
import { PARTNER_DECISIONS, partnerDecisionsFor } from '@/lib/organization-creatives';
import { adsRefused } from '@/lib/server/ads-refusal';
import { apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';

const OUTCOME = {
  approve: 'co_brand_approved',
  decline: 'co_brand_declined',
  withdraw: 'co_brand_withdrawn',
} as const;

function text(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === 'string' ? value.trim() : '';
}

export async function decideCoBrandAction(
  _previous: ActionResult<never> | undefined,
  form: FormData,
): Promise<ActionResult<never>> {
  const businessId = IdSchema.safeParse(text(form, 'businessId'));
  const variantId = IdSchema.safeParse(text(form, 'variantId'));
  if (!businessId.success || !variantId.success) {
    return failure('That creative could not be found.', { code: 'not_found' });
  }
  const decision = PARTNER_DECISIONS.find((candidate) => candidate === text(form, 'decision'));
  if (decision === undefined) {
    return failure('That is not an answer a partner can give.', { code: 'invalid_transition' });
  }
  const from = AD_CREATIVE_VARIANT_STATUSES.find((status) => status === text(form, 'from'));
  if (from !== undefined && !partnerDecisionsFor(from).includes(decision)) {
    return failure('That creative has already moved on. Reload the page.', {
      code: 'invalid_transition',
    });
  }

  const allowed = await authorise(form, businessId.data, ADS_MARKETING);
  if (!allowed.ok) return allowed;

  try {
    AdCreativeVariantSchema.parse(
      await apiFetch<unknown>({
        method: 'POST',
        path: `/businesses/${encodeURIComponent(businessId.data)}/ads/co-branding/${encodeURIComponent(variantId.data)}/${decision}`,
        body: {},
        accessToken: allowed.auth.token,
        forward: await forwardedFromHeaders(),
      }),
    );
  } catch (error) {
    return adsRefused(error);
  }

  const queue = adsConsolePath(businessAds(businessId.data), 'co-branding');
  revalidatePath(queue);
  redirect(`${queue}?done=${OUTCOME[decision]}`);
}
