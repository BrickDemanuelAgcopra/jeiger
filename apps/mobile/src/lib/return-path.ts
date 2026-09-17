/**
 * Where to go after signing in (P63 · TASK-063).
 *
 * A screen that needs a session — the Play arena a push opened on a signed-out
 * phone — sends the visitor to `/(auth)/login` with `next` set to its own
 * path, and the login screen comes back to it. The web does the same with
 * `?next=`; on the web the danger is an open redirect, and on a phone it is
 * the same danger in a smaller coat: `router.replace` navigates to whatever it
 * is given, so a `next` a message could influence has to pass the same
 * allow-list every deep link passes (`DeepLinkTemplateSchema`, through
 * `pathFromDeepLink`). Anything else is the home screen.
 */

import { pathFromDeepLink } from './deep-links';

export const HOME_PATH = '/(tabs)';

/** The in-app path `next` names, or the home screen when it names nothing of ours. */
export function returnPath(next: string | string[] | undefined): string {
  const candidate = Array.isArray(next) ? next[0] : next;
  if (candidate === undefined || candidate.length === 0) return HOME_PATH;
  return pathFromDeepLink(candidate) ?? HOME_PATH;
}
