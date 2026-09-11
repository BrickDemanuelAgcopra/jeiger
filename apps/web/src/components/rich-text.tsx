/**
 * The only place in this app that may render HTML it did not write.
 *
 * CLAUDE.md (Frontend): "User content rendered through React (auto-escaped);
 * rich text sanitized (DOMPurify) before any `dangerouslySetInnerHTML`."
 *
 * ## React escapes everything else, and that is the default
 *
 * `{business.description}` is already safe — React escapes it. This component
 * exists for the narrow case where the content genuinely *is* markup: a
 * business's formatted description, a CMS block (`CMS-*`), an event's rich
 * body. Everything else should render as text and not come near this file.
 *
 * ## Server-side, and an allow-list rather than a deny-list
 *
 * `isomorphic-dompurify` runs the same sanitiser in Node and in the browser, so
 * a Server Component can sanitise once during render rather than shipping the
 * raw string to the client and cleaning it there — which would mean the raw
 * string existed in the page source, where a CSP violation report or a
 * "view source" would show it.
 *
 * The configuration is an **allow-list**: only the tags and attributes named
 * below survive. A deny-list is a list of the attacks somebody thought of.
 *
 * ## `target="_blank"` gets `rel="noopener"` added, not required
 *
 * A sanitiser that only *stripped* dangerous things would leave a link that can
 * reach back through `window.opener`. DOMPurify's hook adds the mitigation
 * instead of removing the link, which keeps the content readable.
 */

import { addHook, sanitize } from 'isomorphic-dompurify';

/** What a JEIGER rich-text field may contain. Nothing here can execute. */
const ALLOWED_TAGS = [
  'p',
  'br',
  'strong',
  'em',
  'b',
  'i',
  'u',
  's',
  'ul',
  'ol',
  'li',
  'blockquote',
  'a',
  'h2',
  'h3',
  'h4',
  'code',
  'pre',
  'hr',
  'span',
] as const;

/**
 * `href` is the only URL-bearing attribute allowed, and DOMPurify checks it
 * against a safe-protocol pattern by default — `javascript:` and `data:` do not
 * survive. No `style`, no `class`, no `id`: the first is a CSS injection
 * surface, and the other two would let content collide with the app's own
 * selectors and with the `#main-content` the skip link targets.
 */
const ALLOWED_ATTR = ['href', 'title', 'target', 'rel'] as const;

let hooked = false;

/** Registered once per process — a hook added per render would run n times. */
function ensureHook(): void {
  if (hooked) return;
  hooked = true;

  addHook('afterSanitizeAttributes', (node) => {
    /*
     * Duck-typed rather than `node instanceof Element`.
     *
     * `isomorphic-dompurify` runs against its own jsdom window on the server, so
     * the node the hook receives comes from a *different realm* than the global
     * `Element` — and a cross-realm `instanceof` is always false. The hook then
     * returned immediately and silently added no `rel` at all, which is the
     * worst kind of failure for a security mitigation: absent, with no error.
     * `test/unit/rich-text.test.ts` caught it.
     */
    const element = node as unknown as {
      tagName?: string;
      hasAttribute?: (name: string) => boolean;
      setAttribute?: (name: string, value: string) => void;
    };
    if (element.tagName !== 'A') return;
    if (typeof element.setAttribute !== 'function') return;

    // Everything from user content leaves the app, so it is all treated as
    // untrusted regardless of where it points.
    if (element.hasAttribute?.('target') === true) {
      element.setAttribute('target', '_blank');
      element.setAttribute('rel', 'noopener noreferrer nofollow');
    } else {
      element.setAttribute('rel', 'nofollow');
    }
  });
}

/** Sanitise a string. Exported so a test can assert the policy directly. */
export function sanitizeRichText(html: string): string {
  ensureHook();

  /*
   * **No `USE_PROFILES`.** Setting it makes DOMPurify ignore `ALLOWED_TAGS` and
   * `ALLOWED_ATTR` entirely and fall back to the profile's own, much wider,
   * HTML allow-list — which permits `style`, `class` and `id`. The first draft
   * of this file set both, believing they combined; `test/unit/rich-text.test.ts`
   * caught it. The explicit lists are the policy, and they are authoritative
   * only when nothing else is.
   */
  return sanitize(html, {
    ALLOWED_TAGS: [...ALLOWED_TAGS],
    ALLOWED_ATTR: [...ALLOWED_ATTR],
    // Namespaced content has its own script surface and none of it is wanted in
    // a business description.
    ALLOWED_NAMESPACES: ['http://www.w3.org/1999/xhtml'],
    ALLOW_DATA_ATTR: false,
    ALLOW_ARIA_ATTR: false,
  });
}

export interface RichTextProps {
  /** Untrusted markup — from a listing, a CMS block or an event body. */
  readonly html: string;
  readonly className?: string;
}

export function RichText({ html, className }: RichTextProps): React.JSX.Element {
  return (
    <div
      className={className}
      // eslint-disable-next-line react/no-danger -- the single audited call
      // site. The value is `sanitizeRichText`'s output and nothing else may
      // reach this attribute anywhere in the app.
      dangerouslySetInnerHTML={{ __html: sanitizeRichText(html) }}
    />
  );
}
