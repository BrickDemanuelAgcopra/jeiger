/**
 * Offline attribution's rows as the wire sees them (P101d · ADR-144). A key
 * is never shown with its secret, sealed or not.
 */

import type { AdAttributionReport, AdConversionKey, AdTrackingNumber } from '@jeiger/contracts';

import type {
  AttributionDayRow,
  ConversionKeyRow,
  TrackingNumberRow,
} from './attribution.store.js';

export function toConversionKey(row: ConversionKeyRow): AdConversionKey {
  return {
    id: row.id,
    organizationId: row.organizationId,
    hint: row.secretHint,
    createdAt: row.createdAt.toISOString(),
    lastUsedAt: row.lastUsedAt?.toISOString() ?? null,
    revokedAt: row.revokedAt?.toISOString() ?? null,
  };
}

export function toTrackingNumber(row: TrackingNumberRow): AdTrackingNumber {
  return {
    id: row.id,
    organizationId: row.organizationId,
    campaignId: row.campaignId,
    businessId: row.businessId,
    number: row.number,
    provider: row.provider,
    createdAt: row.createdAt.toISOString(),
    releasedAt: row.releasedAt?.toISOString() ?? null,
  };
}

export function toAttributionReport(
  campaignId: string,
  from: string,
  to: string,
  days: readonly AttributionDayRow[],
): AdAttributionReport {
  const sum = (pick: (day: AttributionDayRow) => number) =>
    days.reduce((total, day) => total + pick(day), 0);
  return {
    campaignId,
    from,
    to,
    totals: {
      apiConversions: sum((day) => day.apiConversions),
      storeVisits: sum((day) => day.storeVisits),
      counterRedemptions: sum((day) => day.counterRedemptions),
      calls: sum((day) => day.calls),
    },
    days: days.map((day) => ({ ...day })),
  };
}
