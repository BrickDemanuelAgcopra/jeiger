import 'server-only';

/**
 * The AI Receptionist console's reads (P99c · `AIP-1`; the API is P99a's,
 * ADR-133). Every answer is **parsed with the contracts wire schema** (P51):
 * a shape this app does not recognise is `unavailable`, never a form drawn from
 * a guess.
 *
 * The catalogue is `GET …/receptionist/catalogue`, the narrow read P99c added
 * on the owner: the languages and voices a save is checked against, resolved
 * as the save resolves them (the P97d rule), rather than a list in this app.
 */

import {
  ReceptionistAnalyticsSchema,
  ReceptionistCallDetailSchema,
  ReceptionistCallListSchema,
  ReceptionistCatalogueSchema,
  ReceptionistSettingsSchema,
  type ReceptionistAnalytics,
  type ReceptionistCallDetail,
  type ReceptionistCallList,
  type ReceptionistCatalogue,
  type ReceptionistSettings,
} from '@jeiger/contracts';

import type { AnalyticsRange, CallQuery } from '@/lib/receptionist';
import { queryString, readApi, type ReadResult } from '@/lib/server/read';
import { ReceptionistMinutesSchema, type ReceptionistMinutes } from '@jeiger/contracts';

const base = (businessId: string): string =>
  `/businesses/${encodeURIComponent(businessId)}/receptionist`;

export async function receptionistSettings(
  businessId: string,
): Promise<ReadResult<ReceptionistSettings>> {
  return readApi(base(businessId), ReceptionistSettingsSchema);
}

export async function receptionistCatalogue(
  businessId: string,
): Promise<ReadResult<ReceptionistCatalogue>> {
  return readApi(`${base(businessId)}/catalogue`, ReceptionistCatalogueSchema);
}

export async function receptionistCalls(
  businessId: string,
  query: CallQuery,
): Promise<ReadResult<ReceptionistCallList>> {
  return readApi(
    `${base(businessId)}/calls${queryString({ outcome: query.outcome, before: query.before })}`,
    ReceptionistCallListSchema,
  );
}

export async function receptionistCall(
  businessId: string,
  callId: string,
): Promise<ReadResult<ReceptionistCallDetail>> {
  return readApi(
    `${base(businessId)}/calls/${encodeURIComponent(callId)}`,
    ReceptionistCallDetailSchema,
  );
}

export async function receptionistAnalytics(
  businessId: string,
  days: AnalyticsRange,
): Promise<ReadResult<ReceptionistAnalytics>> {
  return readApi(
    `${base(businessId)}/analytics${queryString({ days })}`,
    ReceptionistAnalyticsSchema,
  );
}

/** TASK-334: the plan's call minutes this period. `.loose()`: a reader, as elsewhere here. */
export async function receptionistMinutes(
  businessId: string,
): Promise<ReadResult<ReceptionistMinutes>> {
  return readApi(`${base(businessId)}/minutes`, ReceptionistMinutesSchema.loose());
}
