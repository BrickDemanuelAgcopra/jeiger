import 'server-only';

/**
 * Trust & Safety ▸ Verification reads (P74 · `VER-1`): the queue, one attempt
 * with its evidence, and an account's history — `modules/trust`'s
 * `/admin/verification` routes, each parsed with its contracts wire schema.
 */

import {
  AdminPersonVerificationDetailSchema,
  AdminPersonVerificationPageSchema,
  AdminUserVerificationsSchema,
  type AdminPersonVerificationDetail,
  type AdminPersonVerificationPage,
  type AdminUserVerifications,
  type PersonVerificationKind,
} from '@jeiger/contracts';
import type { z } from 'zod';

import { queryString, readApi, type ReadResult } from '@/lib/server/read';
import { VERIFICATION_PAGE_SIZE, type QueueQuery } from '@/lib/verification-queues';

function parsed<T>(result: ReadResult<unknown>, schema: z.ZodType<T>): ReadResult<T> {
  if (!result.ok) return result;
  const outcome = schema.safeParse(result.data);
  return outcome.success ? { ok: true, data: outcome.data } : { ok: false, reason: 'unavailable' };
}

export async function listAttempts(
  query: QueueQuery & {
    readonly kind?: PersonVerificationKind | undefined;
    readonly offset: number;
  },
): Promise<ReadResult<AdminPersonVerificationPage>> {
  return parsed(
    await readApi<unknown>(
      `/admin/verification/attempts${queryString({
        status: query.status,
        underage: query.underage === true ? 'true' : undefined,
        kind: query.kind,
        limit: VERIFICATION_PAGE_SIZE,
        offset: query.offset,
      })}`,
    ),
    AdminPersonVerificationPageSchema,
  );
}

export async function getAttempt(
  attemptId: string,
): Promise<ReadResult<AdminPersonVerificationDetail>> {
  return parsed(
    await readApi<unknown>(`/admin/verification/attempts/${encodeURIComponent(attemptId)}`),
    AdminPersonVerificationDetailSchema,
  );
}

export async function userVerifications(
  userId: string,
): Promise<ReadResult<AdminUserVerifications>> {
  return parsed(
    await readApi<unknown>(`/admin/verification/users/${encodeURIComponent(userId)}`),
    AdminUserVerificationsSchema,
  );
}
