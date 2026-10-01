import 'server-only';

/**
 * §40 Enterprise & Networks ▸ Pro Networks and ▸ Segments — the reads (P100g ·
 * `NET-1`).
 *
 * Each is parsed with its contracts wire schema (the P51 rule: a `.strict()`
 * schema nobody parses with has already drifted). A refusal is a `ReadNotice`
 * on its panel, never a thrown page — every route here asks
 * `permission.enterprise.read`, and an operator without it should learn that
 * from the panel rather than from an error page.
 */

import {
  AdminNetworkAdminListSchema,
  AdminNetworkListSchema,
  AdminNetworkSchema,
  AdminSegmentListSchema,
  NetworkMembershipListSchema,
  type AdminNetwork,
  type AdminNetworkAdminList,
  type AdminNetworkList,
  type AdminSegmentList,
  type NetworkMembershipList,
  type NetworkStatus,
  type SegmentSubjectType,
} from '@jeiger/contracts';
import type { z } from 'zod';

import { queryString, readApi, type ReadResult } from '@/lib/server/read';

/** One page of the queue and of the segment list. */
export const NETWORK_CONSOLE_PAGE_SIZE = 25;

function parsed<T>(result: ReadResult<unknown>, schema: z.ZodType<T>): ReadResult<T> {
  if (!result.ok) return result;
  const outcome = schema.safeParse(result.data);
  return outcome.success ? { ok: true, data: outcome.data } : { ok: false, reason: 'unavailable' };
}

export async function listNetworks(query: {
  readonly status: NetworkStatus | undefined;
  readonly cursor: string | undefined;
}): Promise<ReadResult<AdminNetworkList>> {
  return parsed(
    await readApi<unknown>(
      `/admin/networks${queryString({
        status: query.status,
        cursor: query.cursor,
        limit: NETWORK_CONSOLE_PAGE_SIZE,
      })}`,
    ),
    AdminNetworkListSchema,
  );
}

export async function readNetwork(networkId: string): Promise<ReadResult<AdminNetwork>> {
  return parsed(
    await readApi<unknown>(`/admin/networks/${encodeURIComponent(networkId)}`),
    AdminNetworkSchema,
  );
}

export async function networkGroups(networkId: string): Promise<ReadResult<NetworkMembershipList>> {
  return parsed(
    await readApi<unknown>(`/admin/networks/${encodeURIComponent(networkId)}/groups`),
    NetworkMembershipListSchema,
  );
}

export async function networkAdmins(networkId: string): Promise<ReadResult<AdminNetworkAdminList>> {
  return parsed(
    await readApi<unknown>(`/admin/networks/${encodeURIComponent(networkId)}/admins`),
    AdminNetworkAdminListSchema,
  );
}

export async function listSegments(query: {
  readonly subjectType?: SegmentSubjectType | undefined;
  readonly subjectId?: string | undefined;
  readonly cursor?: string | undefined;
  readonly limit?: number;
}): Promise<ReadResult<AdminSegmentList>> {
  return parsed(
    await readApi<unknown>(
      `/admin/broadcast-segments${queryString({
        subjectType: query.subjectType,
        subjectId: query.subjectId,
        cursor: query.cursor,
        limit: query.limit ?? NETWORK_CONSOLE_PAGE_SIZE,
      })}`,
    ),
    AdminSegmentListSchema,
  );
}
