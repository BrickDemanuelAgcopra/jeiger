/**
 * Every link the operating system opens, through the same gate as a push's
 * (TASK-109a2, MASVS-PLATFORM-1).
 *
 * `src/lib/deep-links.ts` validated links that arrived from notifications and
 * the app's own code, while a `jeiger://` or `https://jeiger.com/…` link the OS
 * handed over went straight to Expo Router. Now both take `pathFromDeepLink`:
 * the origin must be ours and the path must pass the allow-list. Anything else
 * opens the home screen — a stale or foreign link should open the app, never
 * break it — and a throw is treated the same way, because Expo Router warns
 * that an exception here can crash the app.
 *
 * A provider's answer to a sign-in (`jeiger://auth`, `src/lib/oauth.ts`) is not a
 * place to go: on Android the sign-in screen is still there, waiting for it, so
 * an empty path leaves it where it is. A cold start has no such screen.
 */

import { OAUTH_APP_RETURN_URL } from '@jeiger/contracts';

import { pathFromDeepLink } from '@/lib/deep-links';

export function redirectSystemPath({ path, initial }: { path: string; initial: boolean }): string {
  if (path.split('?')[0] === OAUTH_APP_RETURN_URL) return initial ? '/' : '';

  try {
    return pathFromDeepLink(path) ?? '/';
  } catch {
    return '/';
  }
}
