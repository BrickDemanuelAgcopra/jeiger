import 'server-only';

/**
 * Monetization ▸ Data Licensing — the reads (TASK-106m · `MON-3`; ADR-165),
 * each parsed with its contracts wire schema so a shape the API changes fails
 * here as "unavailable" rather than drawing a wrong figure (the P51 rule).
 *
 * Every route here asks `permission.plan.read` (PRD §12 q1121); it is
 * non-mutating, so the Read-only Auditor sees the whole console. The writes
 * are `data-licensing.actions.ts`, on `permission.finance.manage`.
 *
 * The preview answers 409/503 with a reason the page words
 * (`not_configured`, `source_unavailable`, `too_large`), so it keeps the
 * reason rather than collapsing it into "unavailable".
 */

import {
  AdminDataLicenceInvoiceListSchema,
  AdminDataLicenceListSchema,
  AdminDataLicenceSchema,
  AdminDatasetListSchema,
  AdminDatasetSchema,
  DataReleaseDownloadListSchema,
  DataReleaseListSchema,
  DatasetPreviewSchema,
  DatasetSourceListSchema,
  type AdminDataLicence,
  type AdminDataLicenceInvoiceList,
  type AdminDataLicenceList,
  type AdminDataset,
  type AdminDatasetList,
  type DataLicenceInvoiceStatus,
  type DataLicenceStatus,
  type DataReleaseDownloadList,
  type DataReleaseList,
  type DatasetPreview,
  type DatasetSource,
  type DatasetStatus,
} from '@jeiger/contracts';
import type { z } from 'zod';

import { ApiError, apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';
import { queryString, readApi, type ReadResult } from '@/lib/server/read';
import { accessToken } from '@/lib/server/session';

/** One page of each list, under the API's maximum of 100. */
export const DATA_LICENSING_PAGE_SIZE = 25;

async function parsed<T>(path: string, schema: z.ZodType<T>): Promise<ReadResult<T>> {
  const result = await readApi<unknown>(path);
  if (!result.ok) return result;
  const shape = schema.safeParse(result.data);
  return shape.success ? { ok: true, data: shape.data } : { ok: false, reason: 'unavailable' };
}

/** The sources registered in the API process, with their columns. */
export async function listSources(): Promise<ReadResult<DatasetSource[]>> {
  const result = await parsed('/admin/dataset-sources', DatasetSourceListSchema);
  return result.ok ? { ok: true, data: result.data.items } : result;
}

export function listDatasets(filter: {
  readonly status?: DatasetStatus;
  readonly after?: string;
}): Promise<ReadResult<AdminDatasetList>> {
  return parsed(
    `/admin/datasets${queryString({
      status: filter.status,
      after: filter.after,
      limit: DATA_LICENSING_PAGE_SIZE,
    })}`,
    AdminDatasetListSchema,
  );
}

export function getDataset(id: string): Promise<ReadResult<AdminDataset>> {
  return parsed(`/admin/datasets/${encodeURIComponent(id)}`, AdminDatasetSchema);
}

export type PreviewResult =
  | { readonly ok: true; readonly data: DatasetPreview }
  | {
      readonly ok: false;
      /** The HTTP status, or `null` when nothing answered. */
      readonly status: number | null;
      /**
       * The module's reason when one reached the wire (`too_large` on a 409).
       * A 503's reason never does — the exception filter strips it (q680) — so
       * the page words a 503 from facts it read itself.
       */
      readonly reason: string | null;
      readonly message: string | null;
    };

/** What a release made now would hold — never its rows. */
export async function previewDataset(id: string): Promise<PreviewResult> {
  const token = await accessToken();
  if (token === undefined) return { ok: false, status: 401, reason: null, message: null };
  try {
    const answer = await apiFetch<unknown>({
      path: `/admin/datasets/${encodeURIComponent(id)}/preview`,
      accessToken: token,
      forward: await forwardedFromHeaders(),
    });
    const shape = DatasetPreviewSchema.safeParse(answer);
    return shape.success
      ? { ok: true, data: shape.data }
      : { ok: false, status: null, reason: null, message: null };
  } catch (error) {
    if (!(error instanceof ApiError))
      return { ok: false, status: null, reason: null, message: null };
    const reason = error.envelope.details?.['reason'];
    return {
      ok: false,
      status: error.status,
      reason: typeof reason === 'string' ? reason : null,
      message: error.envelope.message,
    };
  }
}

export function listLicences(filter: {
  readonly status?: DataLicenceStatus;
  readonly datasetId?: string;
  readonly businessId?: string;
  readonly after?: string;
}): Promise<ReadResult<AdminDataLicenceList>> {
  return parsed(
    `/admin/data-licences${queryString({
      status: filter.status,
      datasetId: filter.datasetId,
      businessId: filter.businessId,
      after: filter.after,
      limit: DATA_LICENSING_PAGE_SIZE,
    })}`,
    AdminDataLicenceListSchema,
  );
}

export function getLicence(id: string): Promise<ReadResult<AdminDataLicence>> {
  return parsed(`/admin/data-licences/${encodeURIComponent(id)}`, AdminDataLicenceSchema);
}

/** TASK-106t: invoices, newest first — every licence's, or one licence's or business's. */
export function listInvoices(filter: {
  readonly status?: DataLicenceInvoiceStatus;
  readonly licenceId?: string;
  readonly businessId?: string;
  readonly after?: string;
}): Promise<ReadResult<AdminDataLicenceInvoiceList>> {
  return parsed(
    `/admin/data-licence-invoices${queryString({
      status: filter.status,
      licenceId: filter.licenceId,
      businessId: filter.businessId,
      after: filter.after,
      limit: DATA_LICENSING_PAGE_SIZE,
    })}`,
    AdminDataLicenceInvoiceListSchema,
  );
}

export function listReleases(
  licenceId: string,
  after?: string,
): Promise<ReadResult<DataReleaseList>> {
  return parsed(
    `/admin/data-licences/${encodeURIComponent(licenceId)}/releases${queryString({
      after,
      limit: DATA_LICENSING_PAGE_SIZE,
    })}`,
    DataReleaseListSchema,
  );
}

export function listDownloads(
  licenceId: string,
  after?: string,
): Promise<ReadResult<DataReleaseDownloadList>> {
  return parsed(
    `/admin/data-licences/${encodeURIComponent(licenceId)}/downloads${queryString({
      after,
      limit: DATA_LICENSING_PAGE_SIZE,
    })}`,
    DataReleaseDownloadListSchema,
  );
}
