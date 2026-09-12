import 'server-only';

/**
 * The business activity log (`TASK-033`).
 *
 * `GET /businesses/:id/activity` is scoped at the API to this listing's own
 * `(entity_type, entity_id)` pairs — the `businesses` row, its products,
 * submissions, verifications, closures and reports, and its current team
 * grants. Keyset-paged on `(at, id)` because the table only grows at the head.
 */

import type { AuditPage } from '@jeiger/contracts';

import { queryString, readApi, type ReadResult } from '@/lib/server/read';

export async function activity(
  businessId: string,
  options: { readonly cursor?: string | undefined; readonly limit?: number } = {},
): Promise<ReadResult<AuditPage>> {
  const query = queryString({ cursor: options.cursor, limit: options.limit ?? 50 });
  return readApi<AuditPage>(`/businesses/${encodeURIComponent(businessId)}/activity${query}`);
}
