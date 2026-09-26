import 'server-only';

/**
 * The CMS consoles' reads (P90c · `CMS-1`; ADR-116), each parsed with the
 * contracts wire schema — a `.strict()` schema nothing parses with has already
 * drifted (P51, six sightings), so a shape this console did not expect is an
 * `unavailable` panel rather than a page drawn from a guess.
 *
 * | Read | Route | Permission |
 * | --- | --- | --- |
 * | `listCmsDocuments` | `GET /admin/cms/documents` | `permission.cms.read` |
 * | `cmsDocument` | `GET /admin/cms/documents/:id` | `permission.cms.read` |
 * | `cmsRevision` | `GET /admin/cms/documents/:id/revisions/:v` | `permission.cms.read` |
 * | `legalAcceptanceCounts` | `GET /admin/cms/legal/:kind/acceptances` | `permission.cms.read` |
 * | `cmsGallery` | `GET /galleries/cms/:id` | a CMS reader (`CmsMediaOwnerContributor.isVisible`) |
 */

import {
  CmsDocumentDetailSchema,
  CmsDocumentListSchema,
  CmsRevisionDetailSchema,
  LegalAcceptanceCountsSchema,
  MediaViewSchema,
  type CmsDocumentDetail,
  type CmsDocumentKind,
  type CmsDocumentList,
  type CmsDocumentStatus,
  type CmsDocumentType,
  type CmsRevisionDetail,
  type LegalAcceptanceCounts,
  type LegalDocumentKind,
  type MediaView,
} from '@jeiger/contracts';
import { z } from 'zod';

import { getConfig } from '@/lib/server/config';
import { readApi, type ReadResult } from '@/lib/server/read';

/** A console page. The API caps a page at `MAX_PAGE_SIZE`. */
export const CMS_PAGE_SIZE = 50;

function parsed<T>(result: ReadResult<unknown>, schema: z.ZodType<T>): ReadResult<T> {
  if (!result.ok) return result;
  const checked = schema.safeParse(result.data);
  return checked.success ? { ok: true, data: checked.data } : { ok: false, reason: 'unavailable' };
}

export async function listCmsDocuments(query: {
  readonly type?: CmsDocumentType | undefined;
  readonly kinds?: readonly CmsDocumentKind[] | undefined;
  readonly status?: CmsDocumentStatus | undefined;
  readonly offset?: number | undefined;
  readonly limit?: number | undefined;
}): Promise<ReadResult<CmsDocumentList>> {
  const search = new URLSearchParams();
  if (query.type !== undefined) search.set('type', query.type);
  for (const kind of query.kinds ?? []) search.append('kind', kind);
  if (query.status !== undefined) search.set('status', query.status);
  search.set('limit', String(query.limit ?? CMS_PAGE_SIZE));
  search.set('offset', String(query.offset ?? 0));
  return parsed(
    await readApi<unknown>(`/admin/cms/documents?${search.toString()}`),
    CmsDocumentListSchema,
  );
}

export async function cmsDocument(id: string): Promise<ReadResult<CmsDocumentDetail>> {
  if (!z.uuid().safeParse(id).success) return { ok: false, reason: 'not_found' };
  return parsed(
    await readApi<unknown>(`/admin/cms/documents/${encodeURIComponent(id)}`),
    CmsDocumentDetailSchema,
  );
}

export async function cmsRevision(
  id: string,
  version: number,
): Promise<ReadResult<CmsRevisionDetail>> {
  return parsed(
    await readApi<unknown>(
      `/admin/cms/documents/${encodeURIComponent(id)}/revisions/${String(version)}`,
    ),
    CmsRevisionDetailSchema,
  );
}

export async function legalAcceptanceCounts(
  kind: LegalDocumentKind,
): Promise<ReadResult<LegalAcceptanceCounts>> {
  return parsed(
    await readApi<unknown>(`/admin/cms/legal/${encodeURIComponent(kind)}/acceptances`),
    LegalAcceptanceCountsSchema,
  );
}

/**
 * The pictures uploaded against one document — what its image fields choose
 * from. A draft's pictures are visible to CMS readers only (q730).
 */
export async function cmsGallery(documentId: string): Promise<ReadResult<MediaView[]>> {
  return parsed(
    await readApi<unknown>(`/galleries/cms/${encodeURIComponent(documentId)}?order=recent`),
    z.array(MediaViewSchema),
  );
}

/**
 * The platform's default language — what a publish requires everywhere
 * (`cmsMissingLocale`) and what a new document starts in. The global row, else
 * the catalogued default; `undefined` when neither can be read, and the form
 * then asks for a language with no suggestion.
 */
export async function defaultLanguage(): Promise<string | undefined> {
  const setting = await getConfig('locale.default_language');
  if (!setting.ok) return undefined;
  const global = setting.data.rows.find((row) => row.scope === 'global');
  const value = global?.value ?? setting.data.default;
  return typeof value === 'string' ? value : undefined;
}
