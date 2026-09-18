/**
 * What happens when a push arrives, and when one is tapped (`NOT-1`).
 *
 * Three cases, and they are genuinely different:
 *
 * 1. **A push arrives while the app is foregrounded.** iOS suppresses the
 *    banner by default in that state, so `setNotificationHandler` is what
 *    decides to show it anyway. JEIGER does: every catalogued push template is
 *    something the user asked to be told about, and one that is silently
 *    swallowed because the app happened to be open is a notification that never
 *    happened.
 *
 * 2. **A push is tapped while the app is running.** The response listener fires,
 *    and the deep link routes.
 *
 * 3. **A push is tapped while the app is *not* running.** The listener does not
 *    fire — the app was not there to subscribe — so the tap has to be recovered
 *    from `getLastNotificationResponseAsync()` at startup. Missing this case is
 *    the classic push bug: every notification works except the ones people
 *    actually tap from a locked phone.
 *
 * ## The link is data, never text
 *
 * `push.processor.ts` puts the destination in the payload's `data.deepLink`
 * rather than in the visible body, and its comment says why: a URL in the text
 * is something the user can see and not usefully tap. So this reads `data`, and
 * a push with no `deepLink` simply opens the app.
 */

import * as Notifications from 'expo-notifications';

import { pathFromDeepLink } from '../deep-links';

/**
 * Show a push even when the app is in the foreground. Case 1.
 *
 * Called once at module scope from the root layout — `setNotificationHandler`
 * is global state, and calling it inside an effect would race with a push that
 * arrives during the first render.
 */
export function installForegroundHandler(): void {
  Notifications.setNotificationHandler({
    handleNotification: async () => ({
      shouldShowBanner: true,
      shouldShowList: true,
      shouldPlaySound: true,
      shouldSetBadge: true,
    }),
  });
}

/**
 * The in-app path a notification response points at, or `null`.
 *
 * Exported and pure so the behaviour is testable without a device: given a
 * payload, does this produce the right route? That is the question worth
 * asserting, and it is the one a simulator cannot answer.
 */
export function pathFromNotification(data: unknown): string | null {
  if (typeof data !== 'object' || data === null) return null;

  const link = (data as Record<string, unknown>)['deepLink'];
  if (typeof link !== 'string' || link.length === 0) return null;

  return pathFromDeepLink(link);
}

/**
 * Subscribe to taps. Case 2.
 *
 * @param navigate handed in rather than imported so the listener does not
 * depend on the router — which makes it testable, and avoids a module-scope
 * import of `expo-router` from code that runs before the router exists.
 * @returns the unsubscribe.
 */
export function watchForNotificationTaps(navigate: (path: string) => void): () => void {
  const subscription = Notifications.addNotificationResponseReceivedListener((response) => {
    const path = pathFromNotification(response.notification.request.content.data);
    if (path !== null) navigate(path);
  });

  return () => subscription.remove();
}

/**
 * The tap that launched the app, if any. Case 3.
 *
 * Called once, after the router is mounted. Returns `null` when the app was
 * opened any other way — from the launcher, from a universal link (which Expo
 * Router handles itself), or from a share.
 */
export async function pathFromColdStartNotification(): Promise<string | null> {
  const response = await Notifications.getLastNotificationResponseAsync();
  if (response === null) return null;

  return pathFromNotification(response.notification.request.content.data);
}

/**
 * Case 4 (P73): a push that arrives **while the app is in the foreground**.
 *
 * The banner is the OS's (`installForegroundHandler`); what the app adds is the
 * refresh. A new match, an expiring match, a match's message or a verification
 * decision deep-links to a dating path, and the screen showing that state
 * re-reads its own route rather than waiting to be tapped — the push is the
 * nudge, the API is the answer (`lib/dating/refresh.ts`).
 */
export function watchForegroundNotifications(onData: (data: unknown) => void): () => void {
  const subscription = Notifications.addNotificationReceivedListener((notification) => {
    onData(notification.request.content.data);
  });

  return () => subscription.remove();
}
