import 'server-only';

/**
 * Reviews of this listing, and the replies to them (`REV-1`, feature map §16).
 *
 * ## The reads are the *consumer* routes, deliberately
 *
 * `/reviews/business/:id` is `@Public()` and answers the same rows a visitor
 * sees, plus — because the request carries the owner's token — the private
 * reply threads that owner is party to. A business-scoped duplicate would be a
 * second read path over one table, with one chance of the two disagreeing about
 * what "published" means.
 *
 * ## The aggregate can be `null` while the count is not
 *
 * Below `review.min_reviews_for_display` the platform shows the count and
 * withholds the average, because an average of two is a number that misleads.
 * The screen renders that state as a sentence rather than as a blank cell —
 * "not enough reviews yet" is the fact, and an empty star row is a bug report.
 */

import type { Review } from '@jeiger/contracts';

import { queryString, readApi, type ReadResult } from '@/lib/server/read';

export interface ReviewPage {
  readonly items: readonly Review[];
  readonly total: number;
}

/** What a card shows: the average when it may be shown, and the honest count. */
export interface ReviewSummary {
  readonly aggregate: {
    readonly rating: number | null;
    readonly reviewCount: number;
    readonly displayed: boolean;
  };
  readonly feedback: readonly { kind: string; key: string; count: number }[];
}

export async function reviews(
  businessId: string,
  limit = 25,
): Promise<ReadResult<ReviewPage>> {
  return readApi<ReviewPage>(
    `/reviews/business/${encodeURIComponent(businessId)}${queryString({ limit })}`,
  );
}

export async function reviewSummary(businessId: string): Promise<ReadResult<ReviewSummary>> {
  return readApi<ReviewSummary>(`/reviews/business/${encodeURIComponent(businessId)}/summary`);
}
