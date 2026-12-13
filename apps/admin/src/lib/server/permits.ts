import 'server-only';

/**
 * Businesses ▸ Products ▸ Permits — the review queue's read (TASK-295 ·
 * `BIZ-12` D). `GET /admin/permits` under `permission.business.read`, parsed
 * with the contracts' `.strict()` page schema: a schema nothing parses with has
 * already drifted (P51). Each row's `proofUrls` are short-lived signed URLs the
 * API minted; this console never constructs one.
 */

import {
  AdminPermitPageSchema,
  type AdminPermitPage,
  type PermitKind,
  type PermitStatus,
} from '@jeiger/contracts';

import { PERMIT_PAGE_SIZE } from '@/lib/permit-consoles';
import { queryString, readApi, type ReadResult } from '@/lib/server/read';

export async function listPermits(query: {
  readonly status?: PermitStatus | undefined;
  readonly kind?: PermitKind | undefined;
  readonly offset?: number | undefined;
}): Promise<ReadResult<AdminPermitPage>> {
  const result = await readApi<unknown>(
    `/admin/permits${queryString({
      status: query.status,
      kind: query.kind,
      limit: PERMIT_PAGE_SIZE,
      offset: query.offset === undefined || query.offset === 0 ? undefined : query.offset,
    })}`,
  );
  if (!result.ok) return result;
  const parsed = AdminPermitPageSchema.safeParse(result.data);
  return parsed.success ? { ok: true, data: parsed.data } : { ok: false, reason: 'unavailable' };
}
