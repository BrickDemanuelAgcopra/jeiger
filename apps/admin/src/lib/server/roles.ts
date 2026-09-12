import 'server-only';

/**
 * The gate, and the Roles & Permissions console's reads.
 *
 * ## `currentSession` is the second of three checks
 *
 * `proxy.ts` checked that a session cookie exists. This asks the API who that
 * cookie belongs to and what they hold. The API then re-runs `@AdminOnly()` and
 * `@RequiresPermission()` on every subsequent call regardless — the console's
 * gate exists so it does not render a screen whose every request will 403, and
 * is never the authorisation.
 *
 * It **fails closed**: any failure — an expired token, an unreachable API, a
 * payload that does not parse — returns `undefined`, which the layout turns
 * into the sign-in page. The alternative is a console that renders its full
 * navigation when the API is down, which is when an operator is most likely to
 * be trying something urgent.
 *
 * ## The payload is parsed, not cast
 *
 * `MyRolesSchema.safeParse` rather than `as MyRoles`. The whole console's idea
 * of what the operator may do comes out of this one call; a field the API
 * renamed would otherwise become `undefined` at a `can()` call and silently
 * hide every control, which reads exactly like a permissions bug.
 */

import { cache } from 'react';
import {
  MyRolesSchema,
  type MyRoles,
  type RoleAssignment,
  type RoleSummary,
  type PermissionSummary,
} from '@jeiger/contracts';

import type { AdminSession } from '@/lib/operator';
import { apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';
import { readApi, type ReadResult } from '@/lib/server/read';
import { accessToken } from '@/lib/server/session';

/** `GET /admin/roles` — the catalogue, which offers no write. */
export interface RoleCatalogue {
  readonly roles: readonly RoleSummary[];
  readonly permissions: readonly PermissionSummary[];
}

/**
 * Who is signed in and what they hold, or `undefined`.
 *
 * ## Deduplicated per request, and not cached beyond one
 *
 * `cache()` is React's per-render memo: the layout asks and every screen under
 * it asks again, and without this that is two or three `/me/roles` calls for one
 * page view — which both wastes a round trip and lets the sidebar and the page
 * disagree about what the operator holds if a grant changes between them.
 *
 * It is deliberately **not** cached across requests. `RbacService` caches grants
 * in Redis for 60 seconds and that is where that caching belongs; a console that
 * cached it again would let a revoked role keep working for as long as its own
 * cache lasted, on top of that.
 *
 * The saving is not academic: the console's default throttle bucket is 300
 * requests a minute per address, and a page view already costs several calls.
 * P31's e2e suite tripped it. PRD §12.
 */
export const currentSession = cache(async (): Promise<AdminSession | undefined> => {
  const token = await accessToken();
  if (token === undefined) return undefined;

  try {
    const payload = await apiFetch<unknown>({
      path: '/me/roles',
      accessToken: token,
      forward: await forwardedFromHeaders(),
    });

    const parsed = MyRolesSchema.safeParse(payload);
    return parsed.success ? parsed.data : undefined;
  } catch {
    // Every failure is "not signed in" as far as the shell is concerned. The
    // API is the thing that knows better, and it is asked again on every call.
    return undefined;
  }
});

/** The role and permission catalogue the matrix editor renders. */
export async function roleCatalogue(): Promise<ReadResult<RoleCatalogue>> {
  return readApi<RoleCatalogue>('/admin/roles');
}

/** One account's grants, for the Users console's role panel. */
export async function assignmentsOf(userId: string): Promise<ReadResult<RoleAssignment[]>> {
  return readApi<RoleAssignment[]>(`/admin/users/${encodeURIComponent(userId)}/roles`);
}

/** Re-exported so a screen has one import for the session and its type. */
export type { MyRoles };
