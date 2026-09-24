/** Rows to wire shapes (`@jeiger/contracts` `ads.ts`). Pure. */

import {
  AdLimitsSchema,
  AdTargetingSchema,
  PROMOTION_RULES,
  type AdAdvertiser,
  type AdCampaign,
  type AdCampaignOwner,
  type AdInvoice,
  type AdPackage,
  type AdPromotionKind,
  type CurrencyCode,
} from '@jeiger/contracts';

import type {
  AdCampaignRow,
  AdInvoiceRow,
  AdPackagePriceRow,
  AdPackageRow,
  AdvertiserRow,
} from './entities/ads.entities.js';

const numberOrNull = (value: string | null): number | null =>
  value === null ? null : Number(value);
const iso = (value: Date | null): string | null => (value === null ? null : value.toISOString());

/**
 * Who bought a campaign (P87a), or `null` for a cancelled boost whose buyer has
 * been erased — the one row `ad_campaigns_owner_check` lets have no owner.
 */
export function campaignOwnerOf(
  row: Pick<AdCampaignRow, 'businessId' | 'organizerUserId'>,
): AdCampaignOwner | null {
  if (row.businessId !== null) return { type: 'business', id: row.businessId };
  if (row.organizerUserId !== null) return { type: 'organizer', id: row.organizerUserId };
  return null;
}

export function toCampaign(row: AdCampaignRow): AdCampaign {
  return {
    id: row.id,
    owner: campaignOwnerOf(row),
    kind: row.kind,
    status: row.status,
    name: row.name,
    objective: row.objective,
    subject: { type: row.subjectType, id: row.subjectId },
    placements: [...row.placements],
    // Parsed rather than cast: a jsonb column is whatever was once written.
    targeting: AdTargetingSchema.parse(row.targeting),
    bidModel: row.bidModel,
    bidMinor: numberOrNull(row.bidMinor),
    dailyBudgetMinor: numberOrNull(row.dailyBudgetMinor),
    monthlyBudgetMinor: numberOrNull(row.monthlyBudgetMinor),
    pacing: row.pacing,
    limits: AdLimitsSchema.parse({
      impressionsPerDay: row.impressionsPerDay,
      clicksPerDay: row.clicksPerDay,
    }),
    currency: row.currency as CurrencyCode,
    timezone: row.timezone,
    startsAt: iso(row.startsAt),
    endsAt: iso(row.endsAt),
    packageId: row.packageId,
    priceMinor: numberOrNull(row.priceMinor),
    creative: {
      headline: row.headline,
      body: row.body,
      imageMediaId: row.imageMediaId,
      cta: row.cta,
      reviewStatus: row.reviewStatus,
      reviewNote: row.reviewNote,
      quality: Number(row.quality),
    },
    statusNote: row.statusNote,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function toAdvertiser(row: AdvertiserRow, hasPaymentMethod: boolean): AdAdvertiser {
  return {
    businessId: row.businessId,
    billingUserId: row.billingUserId,
    status: row.status,
    hasPaymentMethod,
    createdAt: row.createdAt.toISOString(),
  };
}

export function toInvoice(row: AdInvoiceRow): AdInvoice {
  return {
    id: row.id,
    businessId: row.businessId,
    periodStart: row.periodStart,
    periodEnd: row.periodEnd,
    amountMinor: Number(row.amountMinor),
    currency: row.currency as CurrencyCode,
    status: row.status,
    transactionId: row.transactionId,
    attempts: row.attempts,
    createdAt: row.createdAt.toISOString(),
  };
}

export function toPackage(row: AdPackageRow, prices: readonly AdPackagePriceRow[]): AdPackage {
  return {
    id: row.id,
    code: row.code,
    kind: row.kind,
    name: row.name,
    description: row.description,
    durationDays: row.durationDays,
    placements: [...PROMOTION_RULES[row.kind as AdPromotionKind].placements],
    active: row.active,
    prices: prices.map((price) => ({
      country: price.country,
      currency: price.currency as CurrencyCode,
      amountMinor: Number(price.amountMinor),
    })),
  };
}
