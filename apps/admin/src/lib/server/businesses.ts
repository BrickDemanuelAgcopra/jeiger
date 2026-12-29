import 'server-only';

/**
 * The Businesses console's reads (`BIZ-1`–`BIZ-7`, feature map §7, §8, §40).
 *
 * Six §40 nodes over `modules/business`: the listings themselves, the
 * submission queue, the verification queue, the edit-and-duplicate reports,
 * venue capability, and product moderation.
 *
 * ## The listing rows are entities, not a projection
 *
 * `GET /admin/businesses` answers `BusinessRow` through the serializer rather
 * than a DTO — a deliberate difference from the public route, which projects.
 * The console wants the whole row including `status`, `claimedAt`,
 * `verifiedAt`, `licenseVerifiedAt` and `venueCapable`, none of which a visitor
 * sees. So the shape is declared here, and only the fields the screens render.
 *
 * ## `status` and `claimedAt` are different questions
 *
 * §40 calls the node *All/Pending/Claimed*, which reads as three statuses and
 * is not: `status` is the lifecycle (`draft`, `published`, `suspended`,
 * `removed`) and *claimed* is `claimed_at IS NOT NULL`. A published listing
 * nobody has claimed and a published listing with an owner are the same status
 * and entirely different things to a support agent, which is why both filters
 * exist.
 */

import {
  DuplicateSuggestionSchema,
  LicenceDetailsReadSchema,
  ProductSchema,
  type BusinessStatus,
  type DuplicateSuggestion,
  type LicenceDetails,
  type ProductStatus,
  type SubmissionStatus,
  type VerificationStatus,
} from '@jeiger/contracts';
import { z } from 'zod';

import { queryString, readApi, type ReadResult } from '@/lib/server/read';

export type { DuplicateSuggestion };

/* --------------------------------------------------------------- listings */

/** The fields of a listing this console renders. */
export interface AdminBusiness {
  readonly id: string;
  readonly slug: string;
  readonly name: string;
  readonly description: string | null;
  readonly status: BusinessStatus;
  readonly ownerUserId: string | null;
  readonly locationId: string | null;
  readonly phone: string | null;
  readonly website: string | null;
  readonly email: string | null;
  readonly priceLevel: number | null;
  readonly specialties: readonly string[];
  readonly highlights: readonly string[];
  readonly venueCapable: boolean;
  readonly venueCapacity: number | null;
  readonly venuePricing: unknown;
  readonly claimedAt: string | null;
  readonly verifiedAt: string | null;
  readonly licenseVerifiedAt: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface BusinessQuery {
  readonly status?: BusinessStatus | undefined;
  readonly ownerUserId?: string | undefined;
  readonly locationId?: string | undefined;
  readonly categoryId?: string | undefined;
  readonly venueCapable?: boolean | undefined;
  readonly claimed?: boolean | undefined;
  readonly q?: string | undefined;
  readonly limit?: number | undefined;
  readonly offset?: number | undefined;
}

export const BUSINESS_PAGE_SIZE = 25;

export async function listBusinesses(
  query: BusinessQuery = {},
): Promise<ReadResult<{ items: AdminBusiness[]; total: number }>> {
  return readApi<{ items: AdminBusiness[]; total: number }>(
    `/admin/businesses${queryString({
      status: query.status,
      ownerUserId: query.ownerUserId,
      locationId: query.locationId,
      categoryId: query.categoryId,
      venueCapable: query.venueCapable === undefined ? undefined : String(query.venueCapable),
      claimed: query.claimed === undefined ? undefined : String(query.claimed),
      q: query.q,
      limit: query.limit ?? BUSINESS_PAGE_SIZE,
      offset: query.offset ?? 0,
    })}`,
  );
}

/** One listing, with the badges and open state the aggregate adds. */
export interface AdminBusinessDetail extends AdminBusiness {
  readonly categoryIds?: readonly string[];
  readonly badges?: readonly string[];
  readonly address?: unknown;
  readonly coordinates?: unknown;
  readonly hours?: unknown;
  readonly timezone?: string | null;
}

export async function getBusiness(id: string): Promise<ReadResult<AdminBusinessDetail>> {
  return readApi<AdminBusinessDetail>(`/admin/businesses/${encodeURIComponent(id)}`);
}

/* ------------------------------------------------------------ submissions */

/** One row of feature map §8's queue. */
export interface AdminSubmission {
  readonly id: string;
  readonly kind: string;
  readonly businessId: string | null;
  readonly status: SubmissionStatus;
  readonly payload: unknown;
  readonly duplicateOfId: string | null;
  readonly duplicateScore: number | null;
  readonly outcome: string | null;
  readonly decisionNote: string | null;
  readonly decidedBy: string | null;
  readonly decidedAt: string | null;
  readonly emailVerifiedAt: string | null;
  /** An approval waiting on the address (TASK-254); absent from a release before it. */
  readonly approvalHeldAt?: string | null;
  readonly createdAt: string;
}

export interface SubmissionQuery {
  readonly status?: SubmissionStatus | undefined;
  readonly kind?: string | undefined;
  readonly businessId?: string | undefined;
}

export async function listSubmissions(
  query: SubmissionQuery = {},
): Promise<ReadResult<{ items: AdminSubmission[]; total: number }>> {
  return readApi<{ items: AdminSubmission[]; total: number }>(
    `/admin/business-submissions${queryString({
      status: query.status,
      kind: query.kind,
      businessId: query.businessId,
      limit: BUSINESS_PAGE_SIZE,
    })}`,
  );
}

export async function getSubmission(id: string): Promise<ReadResult<AdminSubmission>> {
  return readApi<AdminSubmission>(`/admin/business-submissions/${encodeURIComponent(id)}`);
}

/** What the duplicate engine says about this submission, at today's thresholds. */
export interface DuplicateSuggestions {
  readonly items: readonly DuplicateSuggestion[];
  readonly recordedDuplicateOfId: string | null;
  readonly recordedScore: number | null;
}

export async function duplicateSuggestions(
  submissionId: string,
): Promise<ReadResult<DuplicateSuggestions>> {
  const result = await readApi<unknown>(
    `/admin/business-submissions/${encodeURIComponent(submissionId)}/duplicates`,
  );
  if (!result.ok) return result;

  const parsed = z
    .object({
      items: z.array(DuplicateSuggestionSchema),
      recordedDuplicateOfId: z.string().nullable(),
      recordedScore: z.number().nullable(),
    })
    .safeParse(result.data);
  return parsed.success ? { ok: true, data: parsed.data } : { ok: false, reason: 'unavailable' };
}

/* ----------------------------------------------------------- verifications */

export interface AdminVerification {
  readonly id: string;
  readonly subjectType: string;
  readonly subjectId: string;
  readonly kind: string;
  readonly status: VerificationStatus;
  readonly documentMediaIds: readonly string[];
  readonly reference: string | null;
  readonly note: string | null;
  readonly decidedAt: string | null;
  readonly expiresAt: string | null;
  readonly createdAt: string;
}

export async function listVerifications(
  query: { readonly status?: VerificationStatus; readonly kind?: string } = {},
): Promise<ReadResult<{ items: AdminVerification[]; total: number }>> {
  return readApi<{ items: AdminVerification[]; total: number }>(
    `/admin/verifications${queryString({
      status: query.status,
      kind: query.kind,
      limit: BUSINESS_PAGE_SIZE,
    })}`,
  );
}

/**
 * TASK-327 · what the licence requests on a queue page are licences for:
 * trade, issuing authority and region, by verification id. One read per
 * licence row on the page (a page is `BUSINESS_PAGE_SIZE` rows at most). A
 * request with no fields, or one that could not be read, is simply absent —
 * the queue still draws, and the reviewer still has the document.
 */
export async function licenceDetailsFor(
  verificationIds: readonly string[],
): Promise<Map<string, LicenceDetails>> {
  const reads = await Promise.all(
    verificationIds.map(async (id) => {
      const read = await readApi<unknown>(`/admin/verifications/${encodeURIComponent(id)}/licence`);
      if (!read.ok) return undefined;
      const parsed = LicenceDetailsReadSchema.safeParse(read.data);
      return parsed.success && parsed.data.licence !== null
        ? ([id, parsed.data.licence] as const)
        : undefined;
    }),
  );
  return new Map(reads.filter((entry) => entry !== undefined));
}

/* ---------------------------------------------------------------- reports */

/** A suggested edit, a duplicate flag or a fraud report (`BIZ-7`). */
export interface AdminBusinessReport {
  readonly id: string;
  readonly businessId: string;
  readonly kind: string;
  /** `edit_review` or `investigation` — which desk this belongs on. */
  readonly queue: string;
  readonly reporterUserId: string | null;
  readonly status: string;
  readonly payload: unknown;
  readonly resolution: string | null;
  readonly caseId: string | null;
  readonly decidedAt: string | null;
  readonly createdAt: string;
}

export async function listBusinessReports(
  query: { readonly status?: string; readonly kind?: string; readonly businessId?: string } = {},
): Promise<ReadResult<{ items: AdminBusinessReport[]; total: number }>> {
  return readApi<{ items: AdminBusinessReport[]; total: number }>(
    `/admin/businesses/reports${queryString({
      status: query.status,
      kind: query.kind,
      businessId: query.businessId,
      limit: BUSINESS_PAGE_SIZE,
    })}`,
  );
}

/* --------------------------------------------------------------- products */

export interface ProductQuery {
  readonly status?: ProductStatus | undefined;
  readonly businessId?: string | undefined;
  readonly categoryId?: string | undefined;
  readonly featured?: boolean | undefined;
  readonly q?: string | undefined;
}

export const PRODUCT_PAGE_SIZE = 25;

/**
 * The row, plus the one field only the admin route carries.
 *
 * `ProductSchema` is what a *public* response renders, and `moderationNote` is
 * not part of that — it is the reason a rejection gives, and the owner sees it
 * on their own dashboard. So the parser extends rather than restates: the
 * fourteen shared fields stay one definition and only the admin-only one is
 * added here.
 */
const AdminProductSchema = ProductSchema.extend({
  moderationNote: z.string().nullable().default(null),
});

export type AdminProduct = z.infer<typeof AdminProductSchema>;

/**
 * The product catalogue, across every business.
 *
 * `?status=pending` is the moderation queue; unfiltered is what an
 * investigation starts from. Parsed because the row carries `images`, `tags`
 * and a `stockStatus` the screen renders, and a drifted payload would render as
 * an empty product rather than as an error.
 */
export async function listProducts(
  query: ProductQuery = {},
): Promise<ReadResult<{ items: AdminProduct[]; total: number }>> {
  const result = await readApi<unknown>(
    `/admin/products${queryString({
      status: query.status,
      businessId: query.businessId,
      categoryId: query.categoryId,
      featured: query.featured === undefined ? undefined : String(query.featured),
      q: query.q,
      limit: PRODUCT_PAGE_SIZE,
    })}`,
  );
  if (!result.ok) return result;

  const parsed = z
    .object({ items: z.array(AdminProductSchema), total: z.number() })
    .safeParse(result.data);
  return parsed.success ? { ok: true, data: parsed.data } : { ok: false, reason: 'unavailable' };
}
