'use client';

/**
 * The silent refresh (CLAUDE.md, Frontend: "BFF route handlers that set
 * HttpOnly … cookies from API tokens and **refresh silently**").
 *
 * ## How the client knows when, without being able to read the token
 *
 * The access token is `HttpOnly` and unreadable by script — that is the point.
 * What *is* readable is `jg_at_exp`, a millisecond timestamp written beside it.
 * An expiry is not a credential, so publishing it costs nothing and buys the
 * one thing the client needs: the ability to refresh **before** a request fails
 * rather than after it has already 401'd in front of the user.
 *
 * ## One timer, and one in-flight refresh
 *
 * A session is a reuse-detected family (ADR-017): presenting the same refresh
 * token twice revokes the whole family and signs the real user out. Two
 * components each running their own timer would do exactly that. So this
 * mounts once, in the consumer layout, and the module-level `inFlight` promise
 * makes concurrent calls share one request even if it somehow mounts twice.
 * Two **tabs** are two timers on the same cookie, so `refreshAcrossTabs` runs
 * the refresh under a Web Lock and skips it when another tab already moved the
 * expiry (TASK-199b, `lib/client/cross-tab-refresh.ts`).
 *
 * ## It gives up rather than looping
 *
 * A failed refresh means the token is spent, revoked or expired — none of which
 * a retry fixes. The BFF has already cleared the cookies; this navigates to
 * sign-in. A component that retried would hammer the endpoint on behalf of
 * somebody who is simply signed out.
 */

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';

import { EXPIRES_COOKIE } from '@/lib/cookies';
import { refreshAcrossTabs } from '@/lib/client/cross-tab-refresh';
import { mutationHeaders } from '@/lib/client/csrf-client';

/** Refresh this long before the token actually dies. */
const LEAD_TIME_MS = 60_000;

/** Never sooner than this, so a clock skew cannot produce a tight loop. */
const MIN_DELAY_MS = 5_000;

/** Shared across every mount — see the header. */
let inFlight: Promise<boolean> | null = null;

export function SessionRefresher(): null {
  const router = useRouter();

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    function schedule(): void {
      const expiresAt = readExpiry();
      if (expiresAt === undefined) return;

      const delay = Math.max(expiresAt - Date.now() - LEAD_TIME_MS, MIN_DELAY_MS);

      timer = setTimeout(() => {
        void (async () => {
          const ok = await refreshAcrossTabs({
            seen: expiresAt,
            readExpiry,
            refresh: refreshOnce,
            skipped: true,
          });
          if (cancelled) return;

          if (ok) {
            // The cookie has a new expiry; re-read it and schedule the next one.
            schedule();
            // Re-render the server tree so anything derived from the session
            // (the header, a gated control) sees the refreshed state.
            router.refresh();
          } else {
            router.replace('/login');
          }
        })();
      }, delay);
    }

    schedule();

    return () => {
      cancelled = true;
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [router]);

  return null;
}

/** The expiry the server wrote, or `undefined` when there is no session. */
function readExpiry(): number | undefined {
  if (typeof document === 'undefined') return undefined;

  const match = document.cookie.split('; ').find((entry) => entry.startsWith(`${EXPIRES_COOKIE}=`));
  if (match === undefined) return undefined;

  const parsed = Number.parseInt(match.slice(EXPIRES_COOKIE.length + 1), 10);
  return Number.isFinite(parsed) ? parsed : undefined;
}

/** One refresh, shared by every caller that joins it while it is in flight. */
async function refreshOnce(): Promise<boolean> {
  inFlight ??= (async () => {
    try {
      const response = await fetch('/api/auth/refresh', {
        method: 'POST',
        headers: mutationHeaders(),
        credentials: 'same-origin',
      });
      return response.ok;
    } catch {
      // A network blip is not a revoked session, but there is nothing useful to
      // do about it here either: the next scheduled attempt is a minute away
      // and the token is still valid until then.
      return false;
    } finally {
      inFlight = null;
    }
  })();

  return inFlight;
}
