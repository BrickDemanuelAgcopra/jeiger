/**
 * Sets `data-theme` before first paint.
 *
 * ## Why this has to be an inline, blocking script
 *
 * The preset resolves the palette from `prefers-color-scheme` *and* from an
 * explicit `data-theme` attribute (`:root:not([data-theme='dark'])`). A stored
 * preference that only arrived after hydration would mean a visitor who chose
 * dark sees a white page flash first — the "flash of incorrect theme", and the
 * one problem that genuinely cannot be solved from a React effect, because by
 * the time an effect runs the browser has already painted.
 *
 * So it runs synchronously in `<body>`, before anything below it renders.
 *
 * ## It is the only inline script in the app, and it carries the nonce
 *
 * Next stamps its own scripts automatically from the CSP header, but this one
 * is written by hand, so the nonce is passed explicitly. With
 * `script-src 'strict-dynamic' 'nonce-…'` a script without one does not run —
 * which under Report-Only means a violation report rather than an outage, and
 * is exactly the kind of thing the report-only rollout exists to catch.
 *
 * `dangerouslySetInnerHTML` is unavoidable for an inline script and is safe
 * here for the reason the rule exists to check: the content is a **frozen
 * string literal** with no interpolation of anything a user can influence.
 */

/** No template literal, no concatenation, nothing from a request. */
const THEME_SCRIPT = `(function(){try{var t=localStorage.getItem('jg-theme');if(t==='dark'||t==='light'){document.documentElement.setAttribute('data-theme',t)}}catch(e){}})();`;

export function ThemeScript({ nonce }: { readonly nonce?: string | undefined }): React.JSX.Element {
  return (
    <script
      nonce={nonce}
      // eslint-disable-next-line react/no-danger -- see the header: a frozen
      // literal with no interpolation, and the only way to run before paint.
      dangerouslySetInnerHTML={{ __html: THEME_SCRIPT }}
    />
  );
}
