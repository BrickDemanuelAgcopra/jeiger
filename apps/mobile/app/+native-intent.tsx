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
 */

import { pathFromDeepLink } from '@/lib/deep-links';

export function redirectSystemPath({ path }: { path: string; initial: boolean }): string {
  try {
    return pathFromDeepLink(path) ?? '/';
  } catch {
    return '/';
  }
}
