/**
 * One refresh across every open tab (`AUTH-3`; TASK-199b, prod operator
 * 2026-10-27).
 *
 * The API spends a refresh token with `UPDATE … WHERE used_at IS NULL`, so two
 * refreshes presenting the same token resolve to one success and one
 * `reuse_detected`, and reuse detection revokes the whole family (ADR-017,
 * `session.service.ts`). Every tab's `SessionRefresher` schedules from the same
 * `*_at_exp` cookie, so two open tabs would fire together and sign the person
 * out of all of them about every quarter of an hour.
 *
 * So the refresh runs under a Web Lock, which one origin's tabs share, and
 * inside it the expiry cookie is read again. If another tab has already moved
 * it past the one this tick was scheduled from, that tab's rotation is the
 * session now and this tab skips the POST.
 *
 * Without `navigator.locks` (a browser older than 2022) this runs the refresh
 * unguarded, as before: a rare case, recorded as a known limit.
 */

/** Per origin, so the same name in every app never couples two of them. */
export const REFRESH_LOCK = 'jeiger-session-refresh';

export async function refreshAcrossTabs<T>(options: {
  /** The expiry the caller's timer was scheduled from. */
  readonly seen: number | undefined;
  /** Reads the readable expiry cookie as it is now. */
  readonly readExpiry: () => number | undefined;
  /** The POST itself. */
  readonly refresh: () => Promise<T>;
  /** What to answer when another tab already refreshed. */
  readonly skipped: T;
  /** Injected by tests; the browser's own otherwise. */
  readonly locks?: Pick<LockManager, 'request'> | undefined;
}): Promise<T> {
  const locks = options.locks ?? browserLocks();
  if (locks === undefined) return options.refresh();

  return locks.request(REFRESH_LOCK, async () => {
    const current = options.readExpiry();
    if (current !== undefined && options.seen !== undefined && current > options.seen) {
      return options.skipped;
    }
    return options.refresh();
  });
}

function browserLocks(): Pick<LockManager, 'request'> | undefined {
  if (typeof navigator === 'undefined' || !('locks' in navigator)) return undefined;
  return navigator.locks;
}
