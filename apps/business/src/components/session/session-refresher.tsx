'use client';

/**
 * The silent refresh (`AUTH-3`; TASK-199b) — web's `SessionRefresher`, ported.
 *
 * Without it a dashboard session lasted as long as one access token, 15
 * minutes by default: `jgb_at` expired, `proxy.ts` saw no cookie and sent the
 * next click to `/login`. That is the bounce the owner hit on
 * business.jeiger.com (TASK-199's finding).
 *
 * ## How it knows when, without reading the token
 *
 * `jgb_at` is `HttpOnly`. `jgb_at_exp` beside it is a readable millisecond
 * timestamp, which is not a credential, so this refreshes a minute **before**
 * the token dies rather than after a request has failed.
 *
 * ## One timer, one in-flight refresh
 *
 * A refresh token presented twice revokes its whole family (ADR-017). Each
 * signed-in layout mounts this once, only one of them renders at a time, and
 * the module-level `inFlight` promise makes concurrent calls share one request
 * even if it somehow mounts twice. Across **tabs**, `refreshAcrossTabs` runs
 * the refresh under a Web Lock and skips it when another tab already moved the
 * expiry (`lib/client/cross-tab-refresh.ts`).
 *
 * ## A tab that comes back is checked at once
 *
 * Browsers delay timers in a hidden tab and stop them while the machine
 * sleeps, so a timer can fire after the token is already gone. When the page
 * becomes visible again it is rescheduled from the cookie, immediately if the
 * refresh is already due.
 *
 * ## It gives up on a refusal, and only on a refusal
 *
 * A refused refresh means the token is spent, revoked or expired; the route has
 * already cleared the cookies, and this goes to sign-in. An outage (the API
 * down or throttling, the network gone) is not a signed-out user: the cookies
 * are still there, so this tries again in {@link RETRY_DELAY_MS}. Web's
 * refresher sends both to sign-in.
 */

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import type { Route } from 'next';

import { EXPIRES_COOKIE } from '@/lib/cookies';
import { mutationHeaders } from '@/lib/client/csrf-client';
import { refreshAcrossTabs } from '@/lib/client/cross-tab-refresh';
import { isRefusalStatus } from '@/lib/refresh-status';
import { SIGN_IN_PATH } from '@/lib/routes';

/** Refresh this long before the token actually dies. */
const LEAD_TIME_MS = 60_000;

/** Never sooner than this from a timer, so a clock skew cannot produce a tight loop. */
const MIN_DELAY_MS = 5_000;

/** After an outage, try again this much later. */
const RETRY_DELAY_MS = 30_000;

type Outcome = 'refreshed' | 'refused' | 'unreachable';

/** Shared across every mount — see the header. */
let inFlight: Promise<Outcome> | null = null;

export function SessionRefresher(): null {
  const router = useRouter();

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    function schedule(minDelay: number): void {
      if (timer !== undefined) clearTimeout(timer);
      timer = undefined;

      const expiresAt = readExpiry();
      if (expiresAt === undefined) return;

      const delay = Math.max(expiresAt - Date.now() - LEAD_TIME_MS, minDelay);

      timer = setTimeout(() => {
        timer = undefined;
        void (async () => {
          const outcome = await refreshAcrossTabs<Outcome>({
            seen: expiresAt,
            readExpiry,
            refresh: refreshOnce,
            skipped: 'refreshed',
          });
          if (cancelled) return;

          if (outcome === 'refreshed') {
            schedule(MIN_DELAY_MS);
            // Re-render the server tree against the new access cookie.
            router.refresh();
          } else if (outcome === 'unreachable') {
            schedule(RETRY_DELAY_MS);
          } else {
            router.replace(SIGN_IN_PATH as Route);
          }
        })();
      }, delay);
    }

    function onVisible(): void {
      if (document.visibilityState === 'visible') schedule(0);
    }

    schedule(MIN_DELAY_MS);
    document.addEventListener('visibilitychange', onVisible);

    return () => {
      cancelled = true;
      if (timer !== undefined) clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisible);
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
async function refreshOnce(): Promise<Outcome> {
  inFlight ??= (async () => {
    try {
      const response = await fetch('/api/auth/refresh', {
        method: 'POST',
        headers: mutationHeaders(),
        credentials: 'same-origin',
      });
      if (response.ok) return 'refreshed';
      return isRefusalStatus(response.status) ? 'refused' : 'unreachable';
    } catch {
      // A network blip is not a revoked session.
      return 'unreachable';
    } finally {
      inFlight = null;
    }
  })();

  return inFlight;
}
