/**
 * `jeiger.com/b/…` → the same path on the business dashboard (TASK-309).
 *
 * An alert stores one path and every surface puts its own origin before it, so
 * a business's email and inbox links arrive here first. Only a path
 * `isDashboardPath` accepts is forwarded, to the configured origin and nowhere
 * else; the query is dropped, because no alert carries one.
 */

import { isDashboardPath } from '@jeiger/contracts';

export function dashboardRedirect(
  pathname: string,
  businessSiteUrl: string | undefined,
): string | null {
  if (businessSiteUrl === undefined || !isDashboardPath(pathname)) return null;
  try {
    return new URL(pathname, businessSiteUrl).toString();
  } catch {
    return null;
  }
}
