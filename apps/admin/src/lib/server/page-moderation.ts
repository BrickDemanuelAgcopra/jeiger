import 'server-only';

/**
 * The Business Posts and Sponsors queues' reads (P82b · `PAGE-1`).
 *
 * Two modules' tables behind one console apiece, and each read is **parsed with
 * the contracts wire schema** — the P51 rule, which writing these two reads is
 * what exercised: P82a had put `labels` on an album and `decisionNote` on a
 * sponsor and left both out of the `.strict()` schemas beside them, and there
 * was no post schema at all.
 *
 * A refused read is a `ReadNotice` on the panel, never a thrown page: a
 * Read-only Auditor holds `permission.community.read` and not
 * `permission.content.moderate`, so one of these two consoles answering 403 for
 * them is the ordinary case rather than a failure.
 */

import {
  OwnerBusinessPostPageSchema,
  SponsorPageSchema,
  type BusinessPostReviewStatus,
  type OwnerBusinessPostPage,
  type SponsorPage,
  type SponsorStatus,
} from '@jeiger/contracts';
import type { z } from 'zod';

import { PAGE_QUEUE_PAGE_SIZE } from '@/lib/page-queues';
import { queryString, readApi, type ReadResult } from '@/lib/server/read';

function parsed<T>(result: ReadResult<unknown>, schema: z.ZodType<T>): ReadResult<T> {
  if (!result.ok) return result;
  const outcome = schema.safeParse(result.data);
  return outcome.success ? { ok: true, data: outcome.data } : { ok: false, reason: 'unavailable' };
}

export async function listBusinessPosts(query: {
  readonly reviewStatus: BusinessPostReviewStatus;
  readonly offset: number;
}): Promise<ReadResult<OwnerBusinessPostPage>> {
  return parsed(
    await readApi<unknown>(
      `/admin/business-posts${queryString({
        reviewStatus: query.reviewStatus,
        limit: PAGE_QUEUE_PAGE_SIZE,
        offset: query.offset,
      })}`,
    ),
    OwnerBusinessPostPageSchema,
  );
}

export async function listSponsors(query: {
  readonly status: SponsorStatus;
  readonly offset: number;
}): Promise<ReadResult<SponsorPage>> {
  return parsed(
    await readApi<unknown>(
      `/admin/sponsors${queryString({
        status: query.status,
        limit: PAGE_QUEUE_PAGE_SIZE,
        offset: query.offset,
      })}`,
    ),
    SponsorPageSchema,
  );
}
