import 'server-only';

/**
 * API Plans & Metering ▸ SDK licences — the reads (TASK-107j · `MON-4`;
 * P107c's `/admin/sdk/licences`, P107d's `/admin/sdk/invoices`), each parsed
 * with its contracts wire schema so a shape the API changes fails here as
 * "unavailable" rather than drawing a wrong figure (the P51 rule).
 *
 * Every route here asks `permission.api.read` (PRD §12 q1188), the API Plans
 * read; it is non-mutating, so the Read-only Auditor sees the whole console.
 * The writes are `sdk.actions.ts`, on `permission.api.manage`.
 */

import {
  AdminSdkInvoiceListSchema,
  AdminSdkInvoiceSchema,
  SdkKeyListSchema,
  SdkLicenceListSchema,
  SdkLicenceSchema,
  SdkUsageReportSchema,
  type AdminSdkInvoice,
  type AdminSdkInvoiceList,
  type SdkInvoiceKind,
  type SdkInvoiceStatus,
  type SdkKeyList,
  type SdkLicence,
  type SdkLicenceList,
  type SdkLicenceState,
  type SdkUsageReport,
} from '@jeiger/contracts';
import type { z } from 'zod';

import { queryString, readApi, type ReadResult } from '@/lib/server/read';

/** One page of each list, under the API's maximum of 100. */
export const SDK_PAGE_SIZE = 25;

async function parsed<T>(path: string, schema: z.ZodType<T>): Promise<ReadResult<T>> {
  const result = await readApi<unknown>(path);
  if (!result.ok) return result;
  const shape = schema.safeParse(result.data);
  return shape.success ? { ok: true, data: shape.data } : { ok: false, reason: 'unavailable' };
}

const licenceBase = (id: string): string => `/admin/sdk/licences/${encodeURIComponent(id)}`;

/** Every licence, newest first, by state. */
export function listSdkLicences(filter: {
  readonly state?: SdkLicenceState;
  readonly partnerId?: string;
  readonly after?: string;
}): Promise<ReadResult<SdkLicenceList>> {
  return parsed(
    `/admin/sdk/licences${queryString({
      state: filter.state,
      partnerId: filter.partnerId,
      after: filter.after,
      limit: SDK_PAGE_SIZE,
    })}`,
    SdkLicenceListSchema,
  );
}

export function getSdkLicence(id: string): Promise<ReadResult<SdkLicence>> {
  return parsed(licenceBase(id), SdkLicenceSchema);
}

/** A licence's keys, live and revoked — never a secret. */
export function sdkLicenceKeys(id: string): Promise<ReadResult<SdkKeyList>> {
  return parsed(`${licenceBase(id)}/keys`, SdkKeyListSchema);
}

/** A month (`YYYY-MM`, UTC) of a licence's metered calls. */
export function sdkLicenceUsage(id: string, month: string): Promise<ReadResult<SdkUsageReport>> {
  return parsed(`${licenceBase(id)}/usage${queryString({ month })}`, SdkUsageReportSchema);
}

/** Every licence's bills, newest first, by licence, kind and status. */
export function listSdkInvoices(filter: {
  readonly licenceId?: string;
  readonly kind?: SdkInvoiceKind;
  readonly status?: SdkInvoiceStatus;
  readonly after?: string;
}): Promise<ReadResult<AdminSdkInvoiceList>> {
  return parsed(
    `/admin/sdk/invoices${queryString({
      licenceId: filter.licenceId,
      kind: filter.kind,
      status: filter.status,
      after: filter.after,
      limit: SDK_PAGE_SIZE,
    })}`,
    AdminSdkInvoiceListSchema,
  );
}

export function getSdkInvoice(id: string): Promise<ReadResult<AdminSdkInvoice>> {
  return parsed(`/admin/sdk/invoices/${encodeURIComponent(id)}`, AdminSdkInvoiceSchema);
}
