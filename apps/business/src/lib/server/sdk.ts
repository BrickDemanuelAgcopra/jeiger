import 'server-only';

/**
 * SDK licensing, read for the SDK licences section (TASK-107k · `MON-4`;
 * TASK-107c/d's `/businesses/:id/sdk/licences/*`, first called here).
 *
 * The licences, their keys and their usage ask `permission.developer.manage`
 * at the business; the bills ask `permission.billing.manage` (ADR-173), so
 * only a page that knows the member holds it calls {@link sdkInvoices}. None
 * asks the `sdk_licensing` switch: a business can always read what it holds,
 * revoke a key and see what it owes. Each read is parsed with the contracts
 * wire schema (P51), so a shape this console does not recognise is the
 * `unavailable` panel rather than a half-drawn one. Another business's
 * licence is the API's 404 — "no licence with that id".
 */

import {
  SdkInvoiceListSchema,
  SdkKeyListSchema,
  SdkLicenceListSchema,
  SdkLicenceSchema,
  SdkUsageReportSchema,
  type SdkInvoiceList,
  type SdkKeyList,
  type SdkLicence,
  type SdkLicenceList,
  type SdkUsageReport,
} from '@jeiger/contracts';

import { queryString, readApi, type ReadResult } from '@/lib/server/read';

const base = (businessId: string): string =>
  `/businesses/${encodeURIComponent(businessId)}/sdk/licences`;
const one = (businessId: string, licenceId: string): string =>
  `${base(businessId)}/${encodeURIComponent(licenceId)}`;

/** The route's own cap: a licence's bills are two a month, so a page is four years of them. */
const BILLS_PAGE = 100;

export async function sdkLicences(
  businessId: string,
  after: string | undefined,
): Promise<ReadResult<SdkLicenceList>> {
  return readApi(`${base(businessId)}${queryString({ after })}`, SdkLicenceListSchema);
}

export async function sdkLicence(
  businessId: string,
  licenceId: string,
): Promise<ReadResult<SdkLicence>> {
  return readApi(one(businessId, licenceId), SdkLicenceSchema);
}

export async function sdkKeys(
  businessId: string,
  licenceId: string,
): Promise<ReadResult<SdkKeyList>> {
  return readApi(`${one(businessId, licenceId)}/keys`, SdkKeyListSchema);
}

export async function sdkUsage(
  businessId: string,
  licenceId: string,
  month: string,
): Promise<ReadResult<SdkUsageReport>> {
  return readApi(
    `${one(businessId, licenceId)}/usage${queryString({ month })}`,
    SdkUsageReportSchema,
  );
}

/** The licence's bills, newest first. Asks `permission.billing.manage` — money, ADR-173. */
export async function sdkInvoices(
  businessId: string,
  licenceId: string,
  after: string | undefined,
): Promise<ReadResult<SdkInvoiceList>> {
  return readApi(
    `${one(businessId, licenceId)}/invoices${queryString({ after, limit: BILLS_PAGE })}`,
    SdkInvoiceListSchema,
  );
}
