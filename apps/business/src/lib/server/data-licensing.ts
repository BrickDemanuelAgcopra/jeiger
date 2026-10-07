import 'server-only';

/**
 * Data licensing, read for the Data licensing section (TASK-106r · `MON-3`;
 * P106d's `/businesses/:id/{datasets,data-licences}`, first called here).
 *
 * Every read asks `permission.business.analytics` at the business and none
 * asks the switch, so a business can always read what it agreed and was
 * delivered. Each is parsed with the contracts wire schema (P51), so a shape
 * this console does not recognise is the `unavailable` panel rather than a
 * half-drawn one.
 *
 * `releaseContent` is the one read that **writes**: the API records every
 * read of a release's table (`data_release_downloads`, ADR-165 §4). Only the
 * release page calls it, on purpose, never a list.
 */

import {
  DataLicenceInvoiceListSchema,
  DataLicenceListSchema,
  DataLicenceSchema,
  DataReleaseContentSchema,
  DataReleaseListSchema,
  DatasetListSchema,
  DatasetSchema,
  type DataLicence,
  type DataLicenceInvoiceList,
  type DataLicenceList,
  type DataReleaseContent,
  type DataReleaseList,
  type Dataset,
  type DatasetList,
} from '@jeiger/contracts';

import { queryString, readApi, type ReadResult } from '@/lib/server/read';

const base = (businessId: string): string => `/businesses/${encodeURIComponent(businessId)}`;

/** The most licences one page asks for: the route's own cap. */
const LICENCE_PAGE = 100;
/** How many pages "does this business hold one open?" walks before it stops looking. */
const LICENCE_PAGES = 10;

export async function datasetCatalogue(
  businessId: string,
  after: string | undefined,
): Promise<ReadResult<DatasetList>> {
  return readApi(`${base(businessId)}/datasets${queryString({ after })}`, DatasetListSchema);
}

export async function publishedDataset(
  businessId: string,
  datasetId: string,
): Promise<ReadResult<Dataset>> {
  return readApi(`${base(businessId)}/datasets/${encodeURIComponent(datasetId)}`, DatasetSchema);
}

export async function dataLicences(
  businessId: string,
  after: string | undefined,
): Promise<ReadResult<DataLicenceList>> {
  return readApi(
    `${base(businessId)}/data-licences${queryString({ after })}`,
    DataLicenceListSchema,
  );
}

/**
 * Every licence this business holds on one dataset, newest first — what the
 * dataset page needs to know whether one is open. The list is the business's
 * own (a handful), so it is walked rather than given a filter the API lacks.
 */
export async function licencesForDataset(
  businessId: string,
  datasetId: string,
): Promise<ReadResult<readonly DataLicence[]>> {
  const found: DataLicence[] = [];
  let after: string | undefined;
  for (let pageNumber = 0; pageNumber < LICENCE_PAGES; pageNumber += 1) {
    // oxlint-disable-next-line no-await-in-loop -- keyset pages, each after the last.
    const page = await readApi(
      `${base(businessId)}/data-licences${queryString({ after, limit: LICENCE_PAGE })}`,
      DataLicenceListSchema,
    );
    if (!page.ok) return page;
    found.push(...page.data.items.filter((licence) => licence.datasetId === datasetId));
    if (page.data.nextAfter === null) break;
    after = page.data.nextAfter;
  }
  return { ok: true, data: found };
}

export async function dataLicence(
  businessId: string,
  licenceId: string,
): Promise<ReadResult<DataLicence>> {
  return readApi(
    `${base(businessId)}/data-licences/${encodeURIComponent(licenceId)}`,
    DataLicenceSchema,
  );
}

export async function dataReleases(
  businessId: string,
  licenceId: string,
  after: string | undefined,
): Promise<ReadResult<DataReleaseList>> {
  return readApi(
    `${base(businessId)}/data-licences/${encodeURIComponent(licenceId)}/releases${queryString({ after })}`,
    DataReleaseListSchema,
  );
}

/**
 * What a licence has been invoiced, newest first (TASK-106t; P106j's route).
 * Unlike every other read here it asks `permission.billing.manage` — money,
 * PRD §12 q1164 — so only a page that knows the member holds it calls it.
 */
export async function dataLicenceInvoices(
  businessId: string,
  licenceId: string,
  after: string | undefined,
): Promise<ReadResult<DataLicenceInvoiceList>> {
  return readApi(
    `${base(businessId)}/data-licences/${encodeURIComponent(licenceId)}/invoices${queryString({ after })}`,
    DataLicenceInvoiceListSchema,
  );
}

/** A release's table. **Recorded by the API as a download** — call it only to show the table. */
export async function releaseContent(
  businessId: string,
  licenceId: string,
  releaseId: string,
): Promise<ReadResult<DataReleaseContent>> {
  return readApi(
    `${base(businessId)}/data-licences/${encodeURIComponent(licenceId)}/releases/${encodeURIComponent(releaseId)}`,
    DataReleaseContentSchema,
  );
}
