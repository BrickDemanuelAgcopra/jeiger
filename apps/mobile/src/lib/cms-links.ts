/**
 * Following a link an editor wrote (TASK-094h · `CMS-1`) — the phone's
 * `CmsLink` (P90b).
 *
 * `CmsLinkSchema` admits a same-origin path or an `https:` URL and nothing
 * else, and the API refused anything else at publish. So there are two cases:
 * a **path** is a screen in this app (the phone's routes mirror the web's, and
 * a path it does not route lands on the not-found screen, as a web link would),
 * and an **`https:` URL** leaves the app for the system browser — nothing about
 * the reader's session is handed to a site an editor linked to.
 *
 * Anything that is neither is **not followed**: the schema is the API's
 * promise, and this is where the phone holds it to that (`isSafeCmsPath`).
 */

import { router, type Href } from 'expo-router';
import * as WebBrowser from 'expo-web-browser';
import { CmsHttpsUrlSchema, cmsLinkIsExternal, isSafeCmsPath } from '@jeiger/contracts';

export type CmsLinkTarget =
  | { readonly kind: 'external'; readonly url: string }
  | { readonly kind: 'screen'; readonly path: string };

/** What pressing a CMS link does, or `null` when the link must not be followed. */
export function cmsLinkTarget(href: string | null): CmsLinkTarget | null {
  if (href === null) return null;
  if (cmsLinkIsExternal(href)) {
    // The schema the API published it under, not `new URL` — which reads
    // `https:nothing` as a host called "nothing".
    return CmsHttpsUrlSchema.safeParse(href).success ? { kind: 'external', url: href } : null;
  }
  return isSafeCmsPath(href) ? { kind: 'screen', path: href } : null;
}

/** Follow a CMS link, or do nothing for one that must not be followed. */
export function openCmsLink(href: string | null): void {
  const target = cmsLinkTarget(href);
  if (target === null) return;
  if (target.kind === 'external') {
    void WebBrowser.openBrowserAsync(target.url).catch(() => undefined);
    return;
  }
  router.push(target.path as Href);
}
