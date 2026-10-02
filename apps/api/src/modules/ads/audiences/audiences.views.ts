/**
 * Audiences and creative variants on the wire (P101g · `ADS-3`; ADR-145).
 * Nothing here names a member of an audience, or anybody who decided on a
 * variant: the organization and the console see what was decided, not who.
 */

import type { AdAudience, AdCreativeVariant } from '@jeiger/contracts';

import type { CreativeVariantView } from '../creatives/creative-variant.service.js';
import { AudienceService } from './audience.service.js';
import type { AudienceRow } from './audience.store.js';

export function toAudience(row: AudienceRow): AdAudience {
  return {
    id: row.id,
    organizationId: row.organizationId,
    name: row.name,
    // A row whose rules no longer parse reads as none — it cannot be served either.
    rules: AudienceService.rulesOf(row) ?? [],
    campaignsUsing: row.campaignsUsing,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function toCreativeVariant(view: CreativeVariantView): AdCreativeVariant {
  const { row } = view;
  return {
    id: row.id,
    campaignId: row.campaignId,
    organizationId: row.organizationId,
    organizationName: view.organizationName,
    kind: row.kind,
    status: row.status,
    headline: row.headline,
    body: row.body,
    imageMediaId: row.imageMediaId,
    cta: row.cta,
    partner:
      row.partnerBusinessId === null
        ? null
        : { businessId: row.partnerBusinessId, name: view.partnerName },
    partnerDecidedAt: row.partnerDecidedAt?.toISOString() ?? null,
    reviewNote: row.reviewNote,
    previews: [...view.previews],
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}
